/**
 * The Editor's files, on the Workspace's machine (`docs/editor.md` "Files
 * on the Workspace's machine"): one `EditorFiles` per Editor page, working
 * on the Workspace's `Runtime`, so an SSH Workspace edits the files on its
 * host.
 *
 * - **Read**: `stat` and the file's size (`wc -c` on its machine), then
 *   its bytes (`head -c` of that size and a little more, to tell a file
 *   that grew while it was read: it is read again), through `Runtime.exec`
 *   as a write's bytes go. Past `MAX_FILE_BYTES` a file is refused; past
 *   `confirmBytes` (VS Code's large-file confirmation limit, by machine) it
 *   is said to be large (`kind: "large"`) unless the read says it may be
 *   (`large: true`): the page asks first. The bytes become text here, in
 *   DevHub, whichever machine they are on (`textEncoding.ts`, `decodeFile`:
 *   a BOM, else UTF-8, else Shift_JIS or EUC-JP; binary or undecidable,
 *   refused). The BOM is taken off the text and said (`bom`), to be put
 *   back on a write, with the encoding (`encoding`); line ends stay as the
 *   file has them (Monaco keeps a file's CRLF). The hash is the sha256 of
 *   the file's bytes, as its machine takes it.
 *   A followed file read again in the background decodes as the page's
 *   last read of it asked, or in the encoding DevHub last wrote it in.
 * - **Write**: the text in the buffer's encoding (`encodeText`: a
 *   character it does not have refuses the write, named, never a `?`),
 *   with its BOM. The file's hash is taken first (`sha256sum`, or
 *   `shasum -a 256`, on its machine: the file is not read here), and when it
 *   is not the one the buffer was read at (or the file is there when the buffer was
 *   new) the write is refused as changed (`E949`), unless `force` (`:w!`).
 *   The text goes as stdin to `sh -c 'cat > "$1"'` through `Runtime.exec`
 *   rather than `writeTextFile`: a redirection truncates the file and keeps
 *   its mode on both machines, where the remote `writeTextFile` sets the
 *   mode it is given (an executable script would lose its `x`). A new file
 *   gets the machine's umask. Between the check and the write there is a
 *   small window, on SSH most: this is a check, not a lock.
 * - **Watching** the paths the page has loaded (`watch`): locally an
 *   `fs.watch` of each one's directory; on another machine, which has no
 *   watch to offer, a poll at its cadence (`RuntimeCadence`), as Review does.
 *   A path whose hash (taken on its machine, as for a write) is not the one
 *   last read or written is read again and said (`onChange`): its text, or
 *   that it is gone. A path being written is
 *   not looked at until the write is done.
 *
 * **Container files** (`docs/container-workspaces.md` "Path
 * mapping") are read, written and polled the same way, through the
 * Workspace's container toolchain: `EditorFiles` asks for its runtime at
 * every look, so a rebuilt container (another toolchain) is read anew, and
 * a container's side has no tree operations (`TreeRuntime`).
 *
 * The file tree (Wave P, FT1) works here too:
 *
 * - **Listing** a directory (`list`): `runtime.readdir`, every entry, dot
 *   files included; the page sorts them.
 * - **Create** (`create`): refused when something is at the path; the
 *   directories on the way are made (`a/b/c.txt` in one go, as nvim-tree
 *   does), then the directory, or an empty file through
 *   `sh -c 'set -C; : > "$1"'` (no clobber, the machine's umask).
 * - **Rename** (`rename`): refused when the new path is taken; `mv` on the
 *   machine. The old path, and every path under a renamed directory, is no
 *   longer followed from here on, so its going is not said as a deletion:
 *   the page points the buffers at the new path.
 * - **Delete** (`remove`): `removeTree`, for a workspace edit's delete. A
 *   loaded buffer of it hears of it as of any deletion (E211).
 * - **The tree's operations** (`treeOp`, `EditorTreeOpWire`) are confined
 *   to the tree's root: each path is resolved on the machine (`realpath`
 *   of its folder, symbolic links followed, so a link that points out of
 *   the root does not take an operation with it; a link row itself is
 *   moved or trashed as the link) and refused unless it is under the
 *   root's own resolved path; the root itself is never renamed, moved or
 *   trashed. A move or a copy (`transfer`) follows `transferPlan` (never
 *   into itself) and lands under `freeName`'s name (`a copy.txt`), never
 *   over anything. A trash goes to the Trash (`trash`, `shell.trashItem`,
 *   this Mac only), never deleted for good: on another machine it is
 *   refused, and said.
 * - **Following listings** (`watchDirectories`): the tree's open
 *   directories, as files are followed: an `fs.watch` of each locally, a
 *   poll at the cadence elsewhere. A directory whose names (or kinds)
 *   differ from what the page last got is listed again and said
 *   (`onListing`).
 */

import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { watch as watchDirectory, type FSWatcher } from "node:fs";
import { posix } from "node:path";
import type {
	EditorDirectoryChangeWire,
	EditorListingWire,
	EditorPathDoneWire,
	EditorTreeDoneWire,
	EditorTreeOpWire,
	EditorFileChangeWire,
	EditorFileReadWire,
	EditorFileWriteWire,
	EditorFileWrittenWire,
} from "../../ipc/contract.js";
import { failureText } from "../../model/wire.js";
import {
	freeName,
	isWithin,
	transferPlan,
} from "../../model/fileTreeCommands.js";
import { PROBE_LIMITS } from "../runtime/remoteShellRuntime.js";
import { decodeFile, encodeText, type Decoding } from "./textEncoding.js";
import type { Runtime, ToolchainRuntime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";

/**
 * The largest file the Editor opens (256 MiB): Monaco's own bound on
 * whole-text work (`TextModel.LARGE_FILE_HEAP_OPERATION_THRESHOLD`, 256M
 * characters: past it `getValue` throws), as the text crosses to the page as
 * one string. VS Code opens larger ones after asking (1 GB locally); here
 * they are refused (`docs/editor.md` "Large files").
 */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
/**
 * Above this a file is opened only once the person says so: VS Code's
 * `getLargeFileConfirmationLimit` (`platform/files/common/files.ts`), 10 MB
 * on another machine (the whole file crosses the link) and 1024 MB on this
 * one, which is past `MAX_FILE_BYTES`: a local file is never asked about.
 */
export const CONFIRM_REMOTE_BYTES = 10 * 1024 * 1024;
export const CONFIRM_LOCAL_BYTES = 1024 * 1024 * 1024;
/** How long after a directory's event its files are read again. */
const SETTLE_MS = 100;
/** How long a read or a write of a file may go without an answer: 2 minutes, or 128 KiB/s for a large one. */
function transferDeadlineMs(bytes: number): number {
	return Math.max(120_000, Math.ceil(bytes / (128 * 1024)) * 1000);
}
/** How long a size or a hash may take on the file's machine (a hash reads the whole file there). */
const PROBE_DEADLINE_MS = 60_000;
/** How many times a file that changes while it is read is read again. */
const READ_TRIES = 3;

export type FileRead = EditorFileReadWire;
/** A write, by its path on the side this `EditorFiles` works on. */
export type FileWriteRequest = Omit<EditorFileWriteWire, "file"> & {
	readonly path: string;
};
export type FileWritten = EditorFileWrittenWire;
/** A followed file changed, by its path on this side (`EditorFileChangeWire` names the side). */
export interface FileChange {
	readonly path: string;
	readonly read: EditorFileChangeWire["read"];
}

export interface EditorFilesOptions {
	/** `fs.watch` here (the Workspace is on this machine); otherwise a poll. */
	readonly local: boolean;
	/** Above this size a read asks first (`kind: "large"`); VS Code's limit for the machine by default. */
	readonly confirmBytes?: number;
	/** The poll's interval: the machine's cadence (`repositoryPollMs`). */
	readonly pollMs: number;
	onChange(change: FileChange): void;
	/** A followed directory's entries changed (`watchDirectories`). */
	onListing?(change: EditorDirectoryChangeWire): void;
	/**
	 * Put a path in the Trash (`shell.trashItem`): only for files on this
	 * Mac. Without it the tree's trash is refused, never a delete.
	 */
	trash?(path: string): Promise<void>;
	/**
	 * Every failure of a file access here, with the path it was at and
	 * which of the two it was for (`act`: a file's read, write or follow,
	 * or the tree's listing and operations), whatever else is done with it:
	 * the one place a macOS privacy refusal is told apart
	 * (`shell/privacyRefusals.ts`). Only for a Workspace on this Mac.
	 */
	accessFailed?(act: FilesAct, failure: unknown, path: string): void;
}

/** What a file access was for: a file (the Editor's) or the file tree. */
export type FilesAct = "file" | "tree";

/** How long a create, rename or delete may take. */
const PATH_DEADLINE_MS = 30_000;

/** The hash a file's bytes have: what its machine's `sha256sum` says. */
export function hashBytes(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** How a read decodes when nothing says otherwise: by what the file is, Shift_JIS on a tie. */
export const DETECT: Decoding = { fallback: "shift_jis" };

/**
 * What reading, writing and following files needs of where they are: a
 * `ToolchainRuntime` has it, so a container's files are read and written
 * the same way.
 */
export type FilesRuntime = Pick<ToolchainRuntime, "exec" | "stat" | "readdir">;
/** What the file tree's create, rename and delete need too: a machine's `Runtime`. */
export type TreeRuntime = FilesRuntime &
	Pick<Runtime, "makeDirectory" | "removeTree" | "realpath">;

export class EditorFiles<R extends FilesRuntime = TreeRuntime> {
	/**
	 * Each watched path's hash as its machine takes it (`fingerprint`), as it
	 * was last read or written; `null`: not there.
	 */
	private readonly known = new Map<string, string | null>();
	/** How each followed path is decoded when it is read again (`check`): as last read, or as last written. */
	private readonly decodings = new Map<string, Decoding>();
	private watched = new Set<string>();
	/** Where the last read, write or tree act found the files (`resolve`). */
	private held: Promise<R> | undefined;
	private readonly writing = new Set<string>();
	/**
	 * How many writes of DevHub's own each path has had begun: a look that
	 * began before one (a poll's hash taken just before the write's `cat`)
	 * saw the file as it was before it, and is not a change.
	 */
	private readonly writes = new Map<string, number>();
	private readonly directories = new Map<string, FSWatcher>();
	private readonly due = new Map<string, ReturnType<typeof setTimeout>>();
	private poll: ReturnType<typeof setInterval> | undefined;
	private polling = false;
	private closed = false;
	/**
	 * The looks DevHub began by itself (a poll round, a watch's settled
	 * check), still running: `close` waits for them, so that no command of
	 * theirs is still at work where the files are once it is done.
	 */
	private readonly looking = new Set<Promise<void>>();
	/** Each followed directory's entries as the page last got them (`listingKey`). */
	private readonly listed = new Map<string, string>();
	private followedDirectories = new Set<string>();
	private readonly directoryWatchers = new Map<string, FSWatcher>();
	private readonly listingDue = new Map<
		string,
		ReturnType<typeof setTimeout>
	>();

	/**
	 * `runtime` is asked at every look, read and write, never kept: a
	 * container's toolchain is made again when it is rebuilt (another id),
	 * and the old one refuses everything (`container.ts`).
	 */
	constructor(
		private readonly runtime: () => Promise<R>,
		private readonly options: EditorFilesOptions,
	) {}

	/**
	 * The file's text; one over `confirmBytes` only with `large` (the person
	 * said yes), and one over `atMost` bytes never (it is said to be large).
	 */
	async read(
		path: string,
		decoding: Decoding = DETECT,
		large = false,
		atMost?: number,
	): Promise<FileRead> {
		const read = await this.look(this.resolve, path, decoding, large, atMost);
		await this.know(this.resolve, path, read);
		this.decodings.set(path, decoding);
		return read;
	}

	/**
	 * Where the files are, asked of `runtime` for an act of the person's (a
	 * read, a write, the tree's), and held for the polls and watches after
	 * it.
	 */
	private readonly resolve = (): Promise<R> => {
		const runtime = this.runtime();
		this.held = runtime;
		return runtime;
	};

	/**
	 * Where a poll or a watch looks: where the last act found the files,
	 * never asked again. A container's toolchain asked for is a reconnect,
	 * which starts a stopped container (`container.ts`); a poll must not
	 * start one the person stopped. Until the next act it is refused, and
	 * said as a conflict.
	 */
	private readonly polled = (): Promise<R> =>
		this.held ?? Promise.reject(new Error("nothing was read here yet"));

	async write(request: FileWriteRequest): Promise<FileWritten> {
		const { path } = request;
		this.writing.add(path);
		this.writes.set(path, (this.writes.get(path) ?? 0) + 1);
		try {
			const runtime = await this.resolve();
			const kind = await runtime.stat(path);
			if (kind === "directory")
				return { kind: "failed", reason: "フォルダです" };
			const now =
				kind === "absent"
					? null
					: await this.fingerprint(() => Promise.resolve(runtime), path);
			if (!request.force && now?.startsWith("failed:"))
				return {
					kind: "failed",
					reason: now.slice("failed:".length) || "読み込めませんでした",
				};
			if (!request.force && now !== request.hash) return { kind: "changed" };
			const encoded = encodeText(request.text, request.encoding, request.bom);
			if (encoded.kind === "refused")
				return { kind: "failed", reason: encoded.reason };
			const bytes = encoded.bytes;
			const result = await runtime.exec({
				argv: ["/bin/sh", "-c", 'cat > "$1"', "sh", path],
				stdin: bytes,
				deadline: OperationDeadline.in(transferDeadlineMs(bytes.length)),
				cancel: new CancellationToken(),
				limits: PROBE_LIMITS,
			});
			if (result.code !== 0) {
				const said = result.stderr.toString("utf8").trim();
				this.options.accessFailed?.("file", said, path);
				return {
					kind: "failed",
					reason:
						plainReason(said.replace(/^(?:\/bin\/)?sh: (?:\d+: )?/u, "")) ||
						"書き込めませんでした",
				};
			}
			const hash = hashBytes(bytes);
			this.known.set(path, hash);
			this.decodings.set(path, {
				...(this.decodings.get(path) ?? DETECT),
				encoding: request.encoding,
			});
			return {
				kind: "written",
				hash,
				bytes: bytes.length,
				created: now === null,
			};
		} catch (error: unknown) {
			return { kind: "failed", reason: this.failed("file", error, path) };
		} finally {
			this.writing.delete(path);
		}
	}

	/** Follow exactly these paths (the page's loaded file buffers). */
	watch(paths: readonly string[]): void {
		if (this.closed) return;
		this.watched = new Set(paths);
		for (const path of [...this.known.keys()])
			if (!this.watched.has(path)) this.known.delete(path);
		for (const path of [...this.decodings.keys()])
			if (!this.watched.has(path)) this.decodings.delete(path);
		for (const path of [...this.writes.keys()])
			if (!this.watched.has(path) && !this.writing.has(path))
				this.writes.delete(path);
		if (this.options.local) {
			const wanted = new Set(paths.map((path) => posix.dirname(path)));
			for (const [directory, watcher] of this.directories)
				if (!wanted.has(directory)) {
					watcher.close();
					this.directories.delete(directory);
				}
			for (const directory of wanted) this.watchDirectory(directory);
		} else this.updatePoll();
	}

	/** Poll (another machine) while anything is followed. */
	private updatePoll(): void {
		if (this.options.local || this.closed) return;
		if (this.watched.size === 0 && this.followedDirectories.size === 0) {
			if (this.poll !== undefined) clearInterval(this.poll);
			this.poll = undefined;
		} else if (this.poll === undefined) {
			this.poll = setInterval(() => {
				this.background(this.pollRound());
			}, this.options.pollMs);
		}
	}

	/** A directory's entries (the file tree's lazy listing). */
	async list(directory: string): Promise<EditorListingWire> {
		const listing = await this.listNow(directory);
		this.listed.set(directory, listingKey(listing));
		return listing;
	}

	/** Make `path`, a directory or an empty file, and the directories on the way. */
	async create(
		this: EditorFiles<TreeRuntime>,
		path: string,
		directory: boolean,
	): Promise<EditorPathDoneWire> {
		try {
			const runtime = await this.resolve();
			if ((await runtime.stat(path)) !== "absent")
				return {
					kind: "failed",
					reason: `${posix.basename(path)} はすでにあります`,
				};
			await runtime.makeDirectory(directory ? path : posix.dirname(path));
			if (directory) return { kind: "done" };
			return await this.shell(['set -C; : > "$1"', path]);
		} catch (error: unknown) {
			return { kind: "failed", reason: this.failed("tree", error, path) };
		}
	}

	/** Move `from` to `to` (the directories on the way made); refused when `to` is taken. */
	async rename(
		this: EditorFiles<TreeRuntime>,
		from: string,
		to: string,
	): Promise<EditorPathDoneWire> {
		try {
			const runtime = await this.resolve();
			if ((await runtime.stat(from)) === "absent")
				return {
					kind: "failed",
					reason: `${posix.basename(from)} はもうありません`,
				};
			if ((await runtime.stat(to)) !== "absent")
				return {
					kind: "failed",
					reason: `${posix.basename(to)} はすでにあります`,
				};
			await runtime.makeDirectory(posix.dirname(to));
			const done = await this.shell(['mv -- "$1" "$2"', from, to]);
			if (done.kind === "done") this.forget(from);
			return done;
		} catch (error: unknown) {
			return { kind: "failed", reason: this.failed("tree", error, from) };
		}
	}

	/** Delete `path`, and everything in it. */
	async remove(
		this: EditorFiles<TreeRuntime>,
		path: string,
	): Promise<EditorPathDoneWire> {
		try {
			await (await this.resolve()).removeTree(path);
			return { kind: "done" };
		} catch (error: unknown) {
			return { kind: "failed", reason: this.failed("tree", error, path) };
		}
	}

	/**
	 * One of the file tree's operations, confined to its root
	 * (`EditorTreeOpWire`): what it made, and what it could not, with why.
	 */
	async treeOp(
		this: EditorFiles<TreeRuntime>,
		op: EditorTreeOpWire,
	): Promise<EditorTreeDoneWire> {
		const done: { from?: string; path: string }[] = [];
		const failed: { path: string; reason: string }[] = [];
		const fail = (path: string, reason: string) => {
			failed.push({ path, reason });
		};
		let runtime: TreeRuntime;
		let root: string;
		try {
			runtime = await this.resolve();
			root = await runtime.realpath(op.root);
		} catch (error: unknown) {
			const reason = this.failed("tree", error, op.root);
			const paths =
				op.kind === "create"
					? [op.path]
					: op.kind === "rename"
						? [op.from]
						: op.paths;
			return { done, failed: paths.map((path) => ({ path, reason })) };
		}
		const confine = new Confinement(runtime, root, (error, path) => {
			this.options.accessFailed?.("tree", error, path);
		});
		const outside = (path: string) =>
			`${posix.basename(path)} はツリーのルート (${op.root}) の外にあります`;
		switch (op.kind) {
			case "create": {
				if (!(await confine.below(op.path))) {
					fail(op.path, outside(op.path));
					break;
				}
				const made = await this.create(op.path, op.directory);
				if (made.kind === "done") done.push({ path: op.path });
				else fail(op.path, made.reason);
				break;
			}
			case "rename": {
				if (!(await confine.operand(op.from))) {
					fail(op.from, outside(op.from));
					break;
				}
				if (!(await confine.below(op.to))) {
					fail(op.from, outside(op.to));
					break;
				}
				const moved = await this.rename(op.from, op.to);
				if (moved.kind === "done") done.push({ from: op.from, path: op.to });
				else fail(op.from, moved.reason);
				break;
			}
			case "transfer": {
				const folder = await confine.folder(op.folder);
				if (folder === undefined) {
					for (const path of op.paths) fail(path, outside(op.folder));
					break;
				}
				if ((await runtime.stat(op.folder)) !== "directory") {
					for (const path of op.paths)
						fail(path, `${posix.basename(op.folder)} はフォルダではありません`);
					break;
				}
				for (const from of op.paths) {
					const plan = transferPlan(from, op.folder, op.way);
					if (plan.kind === "stay") continue;
					if (plan.kind === "refused") {
						fail(from, plan.why);
						continue;
					}
					const source =
						op.outside === true
							? await confine.resolved(from)
							: await confine.operand(from);
					if (source === undefined) {
						fail(from, outside(from));
						continue;
					}
					// Into itself through a link: refused as a plain path is.
					const resolvedPlan = transferPlan(source, folder, op.way);
					if (resolvedPlan.kind === "refused") {
						fail(from, resolvedPlan.why);
						continue;
					}
					const went = await this.transferOne(runtime, from, op.folder, op.way);
					if ("path" in went) done.push({ from, path: went.path });
					else fail(from, went.reason);
				}
				break;
			}
			case "trash": {
				const trash = this.options.trash;
				for (const path of op.paths) {
					if (trash === undefined) {
						fail(
							path,
							"このワークスペースは別のマシンにあるため、ゴミ箱に入れられません (完全には削除しません)",
						);
						continue;
					}
					if ((await confine.operand(path)) === undefined) {
						fail(path, outside(path));
						continue;
					}
					try {
						await trash(path);
						done.push({ path });
					} catch (error: unknown) {
						fail(path, this.failed("tree", error, path));
					}
				}
				break;
			}
		}
		return { done, failed };
	}

	/** `from` moved or copied into `folder`, under a free name (`freeName`). */
	private async transferOne(
		runtime: TreeRuntime,
		from: string,
		folder: string,
		way: "move" | "copy",
	): Promise<{ readonly path: string } | { readonly reason: string }> {
		try {
			if ((await runtime.stat(from)) === "absent")
				return { reason: `${posix.basename(from)} はもうありません` };
			const name = await freeName(
				posix.basename(from),
				async (one) =>
					(await runtime.stat(posix.join(folder, one))) !== "absent",
			);
			const to = posix.join(folder, name);
			// Looked at again just before the act: a name taken meanwhile is
			// still never overwritten.
			const done = await this.shell([
				`if [ -e "$2" ] || [ -L "$2" ]; then echo "$3 はすでにあります" >&2; exit 1; fi; ${way === "move" ? "mv" : "cp -R"} -- "$1" "$2"`,
				from,
				to,
				name,
			]);
			if (done.kind !== "done") return { reason: done.reason };
			if (way === "move") this.forget(from);
			return { path: to };
		} catch (error: unknown) {
			return { reason: this.failed("tree", error, from) };
		}
	}

	/** Follow exactly these directories' entries (the tree's open ones). */
	watchDirectories(directories: readonly string[]): void {
		if (this.closed) return;
		this.followedDirectories = new Set(directories);
		for (const directory of [...this.listed.keys()])
			if (!this.followedDirectories.has(directory))
				this.listed.delete(directory);
		if (this.options.local) {
			for (const [directory, watcher] of this.directoryWatchers)
				if (!this.followedDirectories.has(directory)) {
					watcher.close();
					this.directoryWatchers.delete(directory);
				}
			for (const directory of directories) this.watchListing(directory);
		} else this.updatePoll();
	}

	/** Look at a followed directory now, and say it if its entries are not what the page got. */
	async checkListing(directory: string): Promise<void> {
		if (this.closed || !this.followedDirectories.has(directory)) return;
		const listing = await this.listNow(directory);
		if (this.closed || !this.followedDirectories.has(directory)) return;
		const key = listingKey(listing);
		if (this.listed.get(directory) === key) return;
		this.listed.set(directory, key);
		this.options.onListing?.({ directory, listing });
	}

	private async listNow(directory: string): Promise<EditorListingWire> {
		try {
			const entries = await (await this.resolve()).readdir(directory);
			return {
				kind: "entries",
				entries: entries.map((entry) => ({
					name: entry.name,
					directory: entry.directory,
				})),
			};
		} catch (error: unknown) {
			return { kind: "failed", reason: this.failed("tree", error, directory) };
		}
	}

	/**
	 * A failure's words for the page, and the failure handed on as it was
	 * (`accessFailed`): the operation says its own failure, and a privacy
	 * refusal is said besides.
	 */
	private failed(act: FilesAct, error: unknown, path: string): string {
		this.options.accessFailed?.(act, error, path);
		return plainReason(failureText(error));
	}

	/** `sh -c script sh args…` on the machine: done, or what it said. */
	private async shell([
		script,
		...args
	]: readonly string[]): Promise<EditorPathDoneWire> {
		const result = await (
			await this.resolve()
		).exec({
			argv: ["/bin/sh", "-c", script, "sh", ...args],
			deadline: OperationDeadline.in(PATH_DEADLINE_MS),
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
		if (result.code === 0) return { kind: "done" };
		const said = result.stderr.toString("utf8").trim();
		// The path the act is on: the file made, or the one moved or copied.
		if (args[0] !== undefined)
			this.options.accessFailed?.("tree", said, args[0]);
		return {
			kind: "failed",
			reason:
				plainReason(
					said.replace(/^(?:\/bin\/)?(?:sh|mv|cp): (?:\d+: )?/u, ""),
				) || "失敗しました",
		};
	}

	/** `path` and everything under it are no longer followed (renamed away). */
	private forget(path: string): void {
		const under = (one: string) => one === path || one.startsWith(`${path}/`);
		for (const one of [...this.watched])
			if (under(one)) this.watched.delete(one);
		for (const one of [...this.known.keys()])
			if (under(one)) this.known.delete(one);
		for (const [one, timer] of this.due)
			if (under(one)) {
				clearTimeout(timer);
				this.due.delete(one);
			}
	}

	private watchListing(directory: string): void {
		if (this.directoryWatchers.has(directory)) return;
		let watcher: FSWatcher;
		try {
			watcher = watchDirectory(directory, () => {
				this.listingSoon(directory);
			});
		} catch (error: unknown) {
			console.error(
				`[devhub] the file tree does not follow ${directory}`,
				error,
			);
			this.options.accessFailed?.("tree", error, directory);
			return;
		}
		watcher.on("error", () => {
			watcher.close();
			this.directoryWatchers.delete(directory);
			this.listingSoon(directory);
		});
		this.directoryWatchers.set(directory, watcher);
	}

	private listingSoon(directory: string): void {
		const was = this.listingDue.get(directory);
		if (was !== undefined) clearTimeout(was);
		this.listingDue.set(
			directory,
			setTimeout(() => {
				this.listingDue.delete(directory);
				this.background(this.checkListing(directory));
			}, SETTLE_MS),
		);
	}

	/**
	 * Follow nothing more; done once every look already begun has ended (a
	 * poll's command may be at work in the container when it is asked).
	 */
	async close(): Promise<void> {
		this.closed = true;
		for (const watcher of this.directories.values()) watcher.close();
		this.directories.clear();
		for (const timer of this.due.values()) clearTimeout(timer);
		this.due.clear();
		for (const watcher of this.directoryWatchers.values()) watcher.close();
		this.directoryWatchers.clear();
		for (const timer of this.listingDue.values()) clearTimeout(timer);
		this.listingDue.clear();
		if (this.poll !== undefined) clearInterval(this.poll);
		this.poll = undefined;
		await Promise.allSettled([...this.looking]);
	}

	/** Keep a look DevHub began by itself until it ends (`close` waits for it). */
	private background(look: Promise<void>): void {
		this.looking.add(look);
		void look.finally(() => this.looking.delete(look));
	}

	/** Look at `path` now, and say it if it is not what was known. */
	async check(path: string): Promise<void> {
		const writes = this.writes.get(path) ?? 0;
		// Not while DevHub writes it, nor once a write has begun since this
		// look did: the next look sees the file as written.
		const away = () =>
			this.closed ||
			!this.watched.has(path) ||
			this.writing.has(path) ||
			(this.writes.get(path) ?? 0) !== writes;
		if (away()) return;
		// Its hash first, taken where the file is: only a file that changed
		// is read (on another machine, the whole file over the link).
		const now = await this.fingerprint(this.polled, path);
		if (away()) return;
		const was = this.known.get(path);
		if (was === undefined) {
			this.known.set(path, now);
			return;
		}
		if (was === now) return;
		// A watched path is a loaded buffer: it was opened, large or not.
		const read = await this.look(
			this.polled,
			path,
			this.decodings.get(path) ?? DETECT,
			true,
		);
		if (away()) return;
		await this.know(this.polled, path, read);
		this.options.onChange({ path, read });
	}

	/**
	 * The file's hash, taken on its machine: the sha256 of its bytes (what a
	 * read's `hash` is, for every file that opens), `null` when nothing is
	 * there, `directory` for one, and `failed:…` when it cannot be taken.
	 */
	private async fingerprint(
		at: () => Promise<R>,
		path: string,
	): Promise<string | null> {
		let result;
		try {
			result = await (
				await at()
			).exec({
				argv: [
					"/bin/sh",
					"-c",
					[
						'if [ -d "$1" ]; then echo directory',
						'elif [ ! -e "$1" ] && [ ! -L "$1" ]; then echo absent',
						'elif command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1"',
						'else shasum -a 256 < "$1"; fi',
					].join("\n"),
					"sh",
					path,
				],
				deadline: OperationDeadline.in(PROBE_DEADLINE_MS),
				cancel: new CancellationToken(),
				limits: PROBE_LIMITS,
			});
		} catch (error: unknown) {
			return `failed:${this.failed("file", error, path)}`;
		}
		const said = result.stdout.toString("utf8").trim().split(/\s+/u)[0] ?? "";
		if (result.code !== 0) {
			const stderr = result.stderr.toString("utf8").trim();
			this.options.accessFailed?.("file", stderr, path);
			return `failed:${stderr}`;
		}
		if (said === "absent") return null;
		return said;
	}

	/** The file's size in bytes, on its machine. */
	private async sizeOf(runtime: FilesRuntime, path: string): Promise<number> {
		const result = await runtime.exec({
			argv: ["/bin/sh", "-c", 'wc -c < "$1"', "sh", path],
			deadline: OperationDeadline.in(PROBE_DEADLINE_MS),
			cancel: new CancellationToken(),
			limits: PROBE_LIMITS,
		});
		const size = Number(result.stdout.toString("utf8").trim());
		if (result.code !== 0 || !Number.isSafeInteger(size)) {
			const said = result.stderr.toString("utf8").trim();
			throw new Error(
				said.replace(/^(?:\/bin\/)?sh: (?:\d+: )?/u, "") ||
					"its size could not be read",
			);
		}
		return size;
	}

	private get confirmBytes(): number {
		return (
			this.options.confirmBytes ??
			(this.options.local ? CONFIRM_LOCAL_BYTES : CONFIRM_REMOTE_BYTES)
		);
	}

	/** The file's first `bytes` bytes, as they are, on its machine. */
	private async bytesOf(
		runtime: FilesRuntime,
		path: string,
		bytes: number,
	): Promise<Buffer> {
		const result = await runtime.exec({
			argv: [
				"/bin/sh",
				"-c",
				'exec head -c "$1" -- "$2"',
				"sh",
				String(bytes),
				path,
			],
			deadline: OperationDeadline.in(transferDeadlineMs(bytes)),
			cancel: new CancellationToken(),
			limits: { ...PROBE_LIMITS, stdoutBytes: bytes },
		});
		if (result.code !== 0) {
			const said = result.stderr.toString("utf8").trim();
			throw new Error(
				said
					.replace(/^(?:\/bin\/)?sh: (?:\d+: )?/u, "")
					.replace(/^head: /u, "") || "読み込めませんでした",
			);
		}
		return result.stdout;
	}

	private async look(
		at: () => Promise<R>,
		path: string,
		decoding: Decoding,
		large: boolean,
		atMost?: number,
	): Promise<FileRead> {
		try {
			const runtime = await at();
			const kind = await runtime.stat(path);
			if (kind === "absent") return { kind: "absent" };
			if (kind === "directory")
				return { kind: "refused", reason: "フォルダです" };
			for (let tries = 1; ; tries++) {
				const size = await this.sizeOf(runtime, path);
				if (size > MAX_FILE_BYTES) return tooLarge();
				if (
					(!large && size > this.confirmBytes) ||
					(atMost !== undefined && size > atMost)
				)
					return { kind: "large", bytes: size };
				// A little more than its size, to tell a file that grew meanwhile.
				const bytes = await this.bytesOf(runtime, path, size + 4096);
				if (bytes.length !== size) {
					// It changed while it was read: again, with its size now.
					if (tries < READ_TRIES) continue;
					return {
						kind: "refused",
						reason: "読み込み中に変更されたため開きません",
					};
				}
				const decoded = decodeFile(bytes, decoding);
				if (decoded.kind === "refused") return decoded;
				return {
					kind: "text",
					text: decoded.text,
					encoding: decoded.encoding,
					bom: decoded.bom,
					...(decoded.ambiguous === undefined
						? {}
						: { ambiguous: decoded.ambiguous }),
					hash: hashBytes(bytes),
				};
			}
		} catch (error: unknown) {
			return {
				kind: "refused",
				reason: this.failed("file", error, path),
				failed: true,
			};
		}
	}

	/** What `path` is now known as, after `read`: its hash; the machine's for a file that did not open. */
	private async know(
		at: () => Promise<R>,
		path: string,
		read: FileRead,
	): Promise<void> {
		switch (read.kind) {
			case "text":
				this.known.set(path, read.hash);
				return;
			case "absent":
				this.known.set(path, null);
				return;
			case "large":
			case "refused":
				this.known.set(path, await this.fingerprint(at, path));
		}
	}

	private watchDirectory(directory: string): void {
		if (this.directories.has(directory)) return;
		let watcher: FSWatcher;
		try {
			watcher = watchDirectory(directory, (_event, name) => {
				const which =
					name === null
						? [...this.watched].filter(
								(path) => posix.dirname(path) === directory,
							)
						: [posix.join(directory, String(name))];
				for (const path of which) if (this.watched.has(path)) this.soon(path);
			});
		} catch (error: unknown) {
			// A directory that is gone has nothing to follow; its files read
			// as deleted on the next look.
			console.error(`[devhub] the Editor does not follow ${directory}`, error);
			this.options.accessFailed?.("file", error, directory);
			return;
		}
		watcher.on("error", (error) => {
			console.error(
				`[devhub] the Editor no longer follows ${directory}`,
				error,
			);
			watcher.close();
			this.directories.delete(directory);
			for (const path of this.watched)
				if (posix.dirname(path) === directory) this.soon(path);
		});
		this.directories.set(directory, watcher);
	}

	private soon(path: string): void {
		const was = this.due.get(path);
		if (was !== undefined) clearTimeout(was);
		this.due.set(
			path,
			setTimeout(() => {
				this.due.delete(path);
				this.background(this.check(path));
			}, SETTLE_MS),
		);
	}

	private async pollRound(): Promise<void> {
		if (this.polling) return;
		this.polling = true;
		try {
			for (const path of [...this.watched]) await this.check(path);
			for (const directory of [...this.followedDirectories])
				await this.checkListing(directory);
		} finally {
			this.polling = false;
		}
	}
}

/**
 * A failure's words as the Editor says them (`docs/editor.md` "Feedback"):
 * plain Japanese for what a file system answers most (a shell's
 * `Permission denied`, Node's `EACCES: …`), the cause's own words
 * otherwise.
 */
export function plainReason(said: string): string {
	const known: readonly [RegExp, string][] = [
		[
			/EACCES|EPERM|Permission denied|Operation not permitted/u,
			"権限がありません",
		],
		[/ENOSPC|No space left on device/u, "ディスクに空きがありません"],
		[/EROFS|Read-only file system/u, "読み取り専用のファイルシステムです"],
		[/EISDIR|Is a directory/u, "フォルダです"],
		[/ENOTDIR|Not a directory/u, "途中のパスがフォルダではありません"],
		[/ENOENT|No such file or directory/u, "ファイルかフォルダがありません"],
		[/EEXIST|File exists/u, "すでにあります"],
	];
	for (const [pattern, words] of known) if (pattern.test(said)) return words;
	return said;
}

function tooLarge(): FileRead {
	return {
		kind: "refused",
		reason: `${String(MAX_FILE_BYTES / 1024 / 1024)} MiB を超えるため開きません`,
	};
}

/** What a listing is, to tell a change: its names and kinds, in order. */
function listingKey(listing: EditorListingWire): string {
	if (listing.kind === "failed") return `failed:${listing.reason}`;
	return JSON.stringify(
		listing.entries
			.map((entry) => `${entry.directory ? "d" : "f"}${entry.name}`)
			.sort(),
	);
}

/**
 * Where the tree's paths really are (`EditorFiles.treeOp`): each resolved
 * on the machine against the root's resolved path, `root`.
 */
class Confinement {
	constructor(
		private readonly runtime: TreeRuntime,
		private readonly root: string,
		/** A path that could not be resolved, as it failed (`accessFailed`). */
		private readonly failed: (error: unknown, path: string) => void,
	) {}

	/**
	 * `path` resolved: the deepest part of it that is there `realpath`ed,
	 * the rest as written. A path with `..` or a NUL is never one.
	 */
	async resolved(path: string): Promise<string | undefined> {
		if (
			!path.startsWith("/") ||
			path.includes("\0") ||
			path.split("/").includes("..")
		)
			return undefined;
		const rest: string[] = [];
		let at = posix.normalize(path);
		while (at !== "/" && (await this.runtime.stat(at)) === "absent") {
			rest.unshift(posix.basename(at));
			at = posix.dirname(at);
		}
		try {
			return posix.join(await this.runtime.realpath(at), ...rest);
		} catch (error: unknown) {
			// Refused as outside the root, as a path that cannot be resolved
			// is; the failure is handed on besides.
			this.failed(error, at);
			return undefined;
		}
	}

	/** A path acted on (renamed, moved, copied, trashed): its folder resolved, itself as it is (a link stays a link). Under the root, never the root. */
	async operand(path: string): Promise<string | undefined> {
		const folder = await this.resolved(posix.dirname(path));
		if (folder === undefined) return undefined;
		const at = posix.join(folder, posix.basename(path));
		return at !== this.root && isWithin(at, this.root) ? at : undefined;
	}

	/** A path to be made (a create's, a rename's new one): under the root, never the root. */
	async below(path: string): Promise<boolean> {
		const at = await this.resolved(path);
		return at !== undefined && at !== this.root && isWithin(at, this.root);
	}

	/** A folder something lands in: the root or under it. */
	async folder(path: string): Promise<string | undefined> {
		const at = await this.resolved(path);
		return at !== undefined && isWithin(at, this.root) ? at : undefined;
	}
}
