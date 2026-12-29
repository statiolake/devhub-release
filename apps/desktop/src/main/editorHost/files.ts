/**
 * The Editor's files, on the Workspace's machine (`docs/editor.md` "Files
 * on the Workspace's machine"): one `EditorFiles` per Editor page, working
 * on the Workspace's `Runtime`, so an SSH Workspace edits the files on its
 * host.
 *
 * - **Read** and **write** are one act each on the file's machine
 *   (`Runtime.readFile`, `Runtime.saveFile`): one command there, no child
 *   process here. What makes a file one that is not read, or not written, is
 *   looked at in that same act.
 * - **Read**: past `MAX_FILE_BYTES` a file is refused; past `confirmBytes`
 *   (VS Code's large-file confirmation limit, by machine) it is said to be
 *   large (`kind: "large"`) unless the read says it may be (`large: true`):
 *   the page asks first. Neither is sent. A file that changed while it was
 *   read is read again. The bytes become text here, in DevHub, whichever
 *   machine they are on (`textEncoding.ts`, `decodeFile`: a BOM, else UTF-8,
 *   else Shift_JIS or EUC-JP; binary or undecidable, refused). The BOM is
 *   taken off the text and said (`bom`), to be put back on a write, with the
 *   encoding (`encoding`); line ends stay as the file has them (Monaco keeps
 *   a file's CRLF). The hash is the sha256 of the file's bytes.
 *   A followed file read again in the background decodes as the page's
 *   last read of it asked, or in the encoding DevHub last wrote it in.
 * - **Write**: the text in the buffer's encoding (`encodeText`: a
 *   character it does not have refuses the write, named, never a `?`),
 *   with its BOM. When the file is not the one the buffer was read at (or is
 *   there when the buffer was new) the write is refused as changed (`E949`),
 *   unless `force` (`:w!`). The file keeps its mode, owner and links; a new
 *   one gets the machine's umask. A connection lost in the middle leaves the
 *   file as it was, or saved whole.
 * - **Watching** the paths the page has loaded (`watch`): locally an
 *   `fs.watch` of each one's directory; on another machine, which has no
 *   watch to offer, a poll at its cadence (`RuntimeCadence`), as Review does.
 *   One round is one command, whatever is followed: it says the version of
 *   each path, and only what is not at the version last read or written is
 *   looked at by itself. That look names the version too, so only a file that
 *   changed is sent; it is said (`onChange`) with its text, or that it is
 *   gone. A look that could not read it (its machine does not answer) tells
 *   of no change, and the next is still told from what the page has. A path
 *   being written is not looked at until the write is done.
 *   A watch that ends is begun again by itself, and everything in its folder
 *   looked at then (`runtime/followedFolder.ts`); a poll goes on, and looks
 *   at once when its machine is back (`lookAgain`) and when the person comes
 *   to the Editor (`arrived`).
 *
 * **Container files** (`docs/container-workspaces.md` "Path
 * mapping") are read, written and polled the same way, through the
 * Workspace's container toolchain: `EditorFiles` asks for its runtime at
 * every look, so a rebuilt container (another toolchain) is read anew. The
 * file tree is the machine's: a container's side is asked for no listing and
 * no act.
 *
 * The file tree works here too:
 *
 * - **Listing** a directory (`list`): `runtime.readdir`, every entry, dot
 *   files included; the page sorts them.
 * - **Its acts** (`treeOp`, `EditorTreeOpWire`) are each one command on the
 *   machine (`treeActs.ts`), what refuses them looked at in it: a path that
 *   resolves (symbolic links followed) outside the tree's root (a link row
 *   itself is moved or trashed as the link; the root itself never is), a
 *   taken name, a folder into itself, nothing there. A create makes the
 *   directories on the way (`a/b/c.txt` in one go, as nvim-tree does). A
 *   move or a copy (`transfer`) lands under a free name (`a copy.txt`),
 *   never over anything. A trash goes to the Trash (`trash`,
 *   `shell.trashItem`, this Mac only), never deleted for good: on another
 *   machine it is refused, and said.
 * - **A workspace edit's** `create`, `rename` and `remove` are the same acts,
 *   anywhere on the machine. A loaded buffer of what is removed hears of it
 *   as of any deletion (E211).
 * - What was moved, and every path under it, is no longer followed from
 *   there, so its going is not said as a deletion: the page points the
 *   buffers at the new path.
 * - **Following listings** (`watchDirectories`): the tree's open
 *   directories, as files are followed: an `fs.watch` of each locally, a
 *   poll at the cadence elsewhere. The page names one once it has just
 *   answered (`unlisted`). A directory whose names (or kinds)
 *   differ from what the page last got is listed again and said
 *   (`onListing`); while its machine does not answer, nothing is.
 */

import { InvariantViolation } from "../../model/invariant.js";
import { megabytes } from "../../model/amounts.js";
import type { Decoding } from "../../model/textEncoding.js";
import { posix } from "node:path";
import type {
	EditorFileWrittenWire,
	EditorFileReadWire,
	EditorDirectoryChangeWire,
	EditorListingWire,
	EditorPathDoneWire,
	EditorTreeDoneWire,
	EditorTreeOpWire,
	EditorFileChangeWire,
	EditorFileWriteWire,
} from "../../ipc/editorFiles.js";
import { failureText, plainReason } from "../../model/failure.js";
import { decodeFile, encodeText } from "./textEncoding.js";
import {
	followFolder,
	type FolderWatch,
	type FollowFailed,
} from "../runtime/followedFolder.js";
import { RuntimeFileError, type ToolchainRuntime } from "../runtime/runtime.js";
import { ANY_VERSION, versionOf, type FileAsk } from "../runtime/wholeFile.js";
import {
	NOT_A_FILE,
	readSettled,
	saveUnanswered,
} from "../runtime/wholeText.js";
import { versionsBy, type Followed } from "../runtime/filesByCommand.js";
import { listingVersion } from "../runtime/wholeFileScripts.js";
import { actPaths, treeAct, type FileTreeAct } from "./treeActs.js";
import { isWithin } from "../../model/pathWithin.js";
import type { EditorHostPorts } from "./editorHost.js";
import { DEFAULT_FALLBACK_ENCODING } from "../../model/textEncoding.js";

/**
 * The largest file the Editor opens (256 MiB): Monaco's own bound on
 * whole-text work (`TextModel.LARGE_FILE_HEAP_OPERATION_THRESHOLD`, 256M
 * characters: past it `getValue` throws), as the text crosses to the page as
 * one string. VS Code opens larger ones after asking (1 GB locally); here
 * they are refused (`docs/editor.md` "Large files").
 */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
/**
 * Above this a file on another machine is opened only once the person says
 * so, since the whole of it crosses the link: VS Code's limit there
 * (`getLargeFileConfirmationLimit`, `platform/files/common/files.ts`). A
 * file on this machine is opened or refused, never asked about.
 */
export const CONFIRM_REMOTE_BYTES = 10 * 1024 * 1024;
/** How long after a directory's event its files are read again. */
const SETTLE_MS = 100;

/** A write, by its path on the side this `EditorFiles` works on. */
export type FileWriteRequest = Omit<EditorFileWriteWire, "file"> & {
	readonly path: string;
};
/** A followed file changed, by its path on this side (`EditorFileChangeWire` names the side). */
export interface FileChange {
	readonly path: string;
	readonly read: EditorFileChangeWire["read"];
}

export interface EditorFilesOptions {
	/** `fs.watch` here (the Workspace is on this machine); otherwise a poll. */
	readonly local: boolean;
	/** Above this size a read asks first (`kind: "large"`): by default `CONFIRM_REMOTE_BYTES` where the files are not `local`, and never where they are. */
	readonly confirmBytes?: number;
	/** The poll's interval: the machine's cadence (`repositoryPollMs`). */
	readonly pollMs: number;
	onChange(change: FileChange): void;
	/** A followed directory's entries changed (`watchDirectories`). */
	onListing?(change: EditorDirectoryChangeWire): void;
	/**
	 * Put a path in the Trash (`shell.trashItem`): only for files on this
	 * Mac. Elsewhere why there is none: the tree's trash is refused with it,
	 * never a delete.
	 */
	readonly trash?: EditorHostPorts["trash"] | string;
	/**
	 * Every failure of a file access here, with the path it was at and
	 * which of the two it was for (`act`: a file's read, write or follow,
	 * or the tree's listing and operations), whatever else is done with it:
	 * the one place a macOS privacy refusal is told apart
	 * (`shell/privacyRefusals.ts`). Only for a Workspace on this Mac.
	 */
	accessFailed?(act: FilesAct, failure: unknown, path: string): void;
	/**
	 * Where it is said that a folder on this machine cannot be followed, and
	 * that it is again (`shell/unfollowedFolders.ts`).
	 */
	unfollowed?(act: FilesAct, folder: string): FollowFailed;
}

/** What a file access was for: a file (the Editor's) or the file tree. */
export type FilesAct = "file" | "tree";

/** Which tool said it, before what it said. */
const TOOL_PREFIX =
	/^(?:\/bin\/)?(?:sh: (?:(?:line )?\d+: )?|(?:mv|cp|rm|mkdir|ls): )/u;

/** How a read decodes when nothing says otherwise: by what the file is, Shift_JIS on a tie. */
export const DETECT: Decoding = { fallback: DEFAULT_FALLBACK_ENCODING };

/**
 * What reading, writing and following files needs of where they are: a
 * `ToolchainRuntime` has it, so a container's files are read and written
 * the same way.
 */
export type FilesRuntime = Pick<
	ToolchainRuntime,
	"readFile" | "saveFile" | "readdir" | "exec"
>;

/** What moves in bursts, looked at once each has been still for `SETTLE_MS`. */
class Settling {
	readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

	constructor(private readonly look: (path: string) => void) {}

	soon(path: string): void {
		this.drop(path);
		this.#timers.set(
			path,
			setTimeout(() => {
				this.#timers.delete(path);
				this.look(path);
			}, SETTLE_MS),
		);
	}

	paths(): readonly string[] {
		return [...this.#timers.keys()];
	}

	drop(path: string): void {
		clearTimeout(this.#timers.get(path));
		this.#timers.delete(path);
	}

	clear(): void {
		for (const path of this.paths()) this.drop(path);
	}
}

export class EditorFiles {
	/**
	 * What each watched path was when it was last read or written: the hash
	 * of the file's bytes, `null` when it was not there, and otherwise what
	 * stood in the way of reading it (`Look`).
	 */
	private readonly known = new Map<string, string | null>();
	/** How each followed path is decoded when it is read again (`check`): as last read, or as last written. */
	private readonly decodings = new Map<string, Decoding>();
	/** The file's own path of each that was read by another (a link): where a change of it is told. */
	private readonly reals = new Map<string, string>();
	private watched = new Set<string>();
	/** Where the last read, write or tree act found the files (`resolve`). */
	private held: Promise<FilesRuntime> | undefined;
	private readonly writing = new Set<string>();
	/**
	 * How many writes of DevHub's own each path has had begun: a look that
	 * began before one (a poll that hashed the file just before the write)
	 * saw the file as it was before it, and is not a change.
	 */
	private readonly writes = new Map<string, number>();
	private readonly directories = new Map<string, FolderWatch>();
	private readonly due = new Settling((path) => {
		this.background(this.check(path));
	});
	private poll: ReturnType<typeof setInterval> | undefined;
	private polling = false;
	/** When the last round of the poll ended. */
	private looked = -Infinity;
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
	/**
	 * The directories whose last listing failed. Following one on this
	 * machine asks the disk on main's own thread (`fs.watch`), so one that
	 * did not answer would stop DevHub: it is followed once it is listed.
	 */
	private readonly unlisted = new Set<string>();
	private readonly directoryWatchers = new Map<string, FolderWatch>();
	private readonly listingDue = new Settling((directory) => {
		this.background(this.checkListing(directory));
	});

	/**
	 * `runtime` is asked at every look, read and write, never kept: a
	 * container's toolchain is made again when it is rebuilt (another id),
	 * and the old one refuses everything (`container.ts`).
	 */
	constructor(
		private readonly runtime: () => Promise<FilesRuntime>,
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
	): Promise<EditorFileReadWire> {
		const { read, version } = await this.look(this.resolve, path, decoding, {
			atMost: Math.min(
				large ? MAX_FILE_BYTES : this.confirmBytes,
				atMost ?? MAX_FILE_BYTES,
				MAX_FILE_BYTES,
			),
		});
		if (read === undefined)
			throw new Error("a read that named no version was told it is the same");
		// A file the person is asked about first was not read: what the page
		// has of it, if anything, is what it was.
		if (read.kind !== "large") this.known.set(path, version);
		this.foundAt(path, read);
		this.decodings.set(path, decoding);
		return read;
	}

	/**
	 * Where the files are, asked of `runtime` for an act of the person's (a
	 * read, a write, the tree's), and held for the polls and watches after
	 * it.
	 */
	private readonly resolve = (): Promise<FilesRuntime> => {
		const runtime = this.runtime();
		this.held = runtime;
		return runtime;
	};

	/**
	 * Where a poll or a watch looks: where the last act found the files,
	 * never asked again. A container's toolchain asked for is a reconnect,
	 * which starts a stopped container (`container.ts`); a poll must not
	 * start one the person stopped. Until the next act a look learns
	 * nothing, and tells nothing.
	 */
	private readonly polled = (): Promise<FilesRuntime> =>
		this.held ?? Promise.reject(new Error("nothing was read here yet"));

	async write(request: FileWriteRequest): Promise<EditorFileWrittenWire> {
		const { path } = request;
		this.writing.add(path);
		this.writes.set(path, (this.writes.get(path) ?? 0) + 1);
		try {
			const encoded = encodeText(request.text, request.encoding, request.bom);
			if (encoded.kind === "refused")
				return { kind: "failed", reason: encoded.reason };
			const saved = await (
				await this.resolve()
			).saveFile(
				path,
				encoded.bytes,
				request.force ? ANY_VERSION : request.hash,
			);
			switch (saved.kind) {
				case "changed":
					return { kind: "changed" };
				case "directory":
				case "special":
					return { kind: "failed", reason: NOT_A_FILE[saved.kind] };
				case "refused":
					return {
						kind: "failed",
						reason: saved.reason,
						...(saved.unversioned ? { unversioned: true } : {}),
					};
				case "unanswered":
					return {
						kind: "failed",
						reason: `${saveUnanswered(saved.reason)}。もう一度保存してください`,
					};
				case "written":
					this.known.set(path, saved.version);
					this.decodings.set(path, {
						...(this.decodings.get(path) ?? DETECT),
						encoding: request.encoding,
					});
					return {
						kind: "written",
						hash: saved.version,
						bytes: encoded.bytes.length,
						created: saved.created,
					};
			}
		} catch (error: unknown) {
			return {
				kind: "failed",
				reason: this.failed("file", error, path, "書き込めませんでした"),
			};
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
		for (const path of [...this.reals.keys()])
			if (!this.watched.has(path)) this.reals.delete(path);
		for (const path of [...this.writes.keys()])
			if (!this.watched.has(path) && !this.writing.has(path))
				this.writes.delete(path);
		if (this.options.local) {
			const wanted = new Set(
				paths.flatMap((path) => this.namesOf(path).map(posix.dirname)),
			);
			for (const [directory, watcher] of this.directories)
				if (!wanted.has(directory)) {
					watcher.close();
					this.directories.delete(directory);
				}
			for (const directory of wanted) this.watchDirectory(directory);
		} else this.updatePoll();
	}

	/** The machine is back: look at everything followed now, not at the next round. */
	lookAgain(): void {
		if (this.poll !== undefined) this.background(this.pollRound());
	}

	/** The person came to the Editor: as `lookAgain`, unless a round ended less than `minMs` ago. */
	arrived(minMs: number): void {
		if (performance.now() - this.looked >= minMs) this.lookAgain();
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
		if (
			this.options.local &&
			!this.closed &&
			listing.kind === "entries" &&
			this.followedDirectories.has(directory)
		)
			this.watchListing(directory);
		return listing;
	}

	/** Make `path`, a directory or an empty file, and the directories on the way: a workspace edit's, anywhere. */
	async create(path: string, directory: boolean): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "create", root: "/", path, directory }));
	}

	/** Move `from` to `to` (the directories on the way made); refused when `to` is taken. */
	async rename(from: string, to: string): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "rename", root: "/", from, to }));
	}

	/** Delete `path`, and everything in it. */
	async remove(path: string): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "remove", root: "/", paths: [path] }));
	}

	/**
	 * One of the file tree's operations, confined to its root
	 * (`EditorTreeOpWire`): what it made, and what it could not, with why.
	 */
	async treeOp(op: EditorTreeOpWire): Promise<EditorTreeDoneWire> {
		if (op.kind !== "trash") return this.act(op);
		const trash = this.options.trash;
		if (trash === undefined)
			throw new InvariantViolation("these files have no word on the Trash");
		if (typeof trash === "string")
			return {
				done: [],
				failed: op.paths.map((path) => ({
					path,
					reason: trash,
				})),
			};
		// The Trash is macOS's to fill: the machine is asked where each path is.
		const { done: placed, failed } = await this.act({ ...op, kind: "place" });
		const done: { path: string }[] = [];
		const refused = [...failed];
		for (const { path } of placed)
			try {
				await trash(path);
				done.push({ path });
			} catch (error: unknown) {
				refused.push({ path, reason: this.failed("tree", error, path) });
			}
		return { done, failed: refused };
	}

	/** `act` done on the machine (`treeActs.ts`): what it made, and what it could not, with why. */
	private async act(act: FileTreeAct): Promise<EditorTreeDoneWire> {
		const done: EditorTreeDoneWire["done"][number][] = [];
		const failed: EditorTreeDoneWire["failed"][number][] = [];
		let runtime: FilesRuntime;
		try {
			runtime = await this.resolve();
		} catch (error: unknown) {
			for (const path of actPaths(act))
				failed.push({ path, reason: this.failed("tree", error, path) });
			return { done, failed };
		}
		const moves =
			act.kind === "rename" || (act.kind === "transfer" && act.way === "move");
		for (const result of await treeAct(runtime, act))
			switch (result.kind) {
				case "done":
					if (moves) this.forget(result.path);
					done.push(
						act.kind === "rename" || act.kind === "transfer"
							? { from: result.path, path: result.to }
							: { path: result.to },
					);
					break;
				case "refused":
					failed.push({ path: result.path, reason: result.reason });
					break;
				case "failed":
					this.options.accessFailed?.("tree", result.reason, result.path);
					failed.push({
						path: result.path,
						reason:
							plainReason(result.reason.replace(TOOL_PREFIX, "")) ||
							"失敗しました",
					});
					break;
			}
		return { done, failed };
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
			for (const directory of directories)
				if (!this.unlisted.has(directory)) this.watchListing(directory);
		} else this.updatePoll();
	}

	/** Look at a followed directory now, and say it if its entries are not what the page got. */
	async checkListing(directory: string): Promise<void> {
		if (this.closed || !this.followedDirectories.has(directory)) return;
		const listing = await this.listNow(directory);
		if (this.closed || !this.followedDirectories.has(directory)) return;
		// What the page shows stands: that the machine does not answer is said
		// of the machine (`Runtime.silence`), a disk of this one's that does not
		// as a folder that is not followed.
		if (listing.kind === "failed" && listing.unanswered) return;
		const key = listingKey(listing);
		if (this.listed.get(directory) === key) return;
		this.listed.set(directory, key);
		this.options.onListing?.({ directory, listing });
	}

	private async listNow(directory: string): Promise<EditorListingWire> {
		try {
			const entries = await (await this.resolve()).readdir(directory);
			this.unlisted.delete(directory);
			return {
				kind: "entries",
				entries: entries.map((entry) => ({
					name: entry.name,
					directory: entry.directory,
				})),
			};
		} catch (error: unknown) {
			this.unlisted.add(directory);
			return {
				kind: "failed",
				reason: this.failed("tree", error, directory),
				...(answered(error) ? {} : { unanswered: true }),
			};
		}
	}

	/**
	 * A failure's words for the page, and the failure handed on as it was
	 * (`accessFailed`): the operation says its own failure, and a privacy
	 * refusal is said besides. `words`: what a file failure is said as when
	 * DevHub has no plain words for it, with the machine's beside them.
	 */
	private failed(
		act: FilesAct,
		error: unknown,
		path: string,
		words?: string,
	): string {
		this.options.accessFailed?.(act, error, path);
		if (words === undefined || !(error instanceof RuntimeFileError))
			return plainReason(failureText(error));
		const said = (error.code ?? "").replace(TOOL_PREFIX, "");
		const plain = plainReason(said);
		if (plain !== said) return plain;
		return said === "" ? words : `${words}（${said}）`;
	}

	/** `path` and everything under it are no longer followed (renamed away). */
	private forget(path: string): void {
		for (const one of [...this.watched])
			if (isWithin(one, path)) this.watched.delete(one);
		for (const one of [...this.known.keys()])
			if (isWithin(one, path)) this.known.delete(one);
		for (const one of this.due.paths())
			if (isWithin(one, path)) this.due.drop(one);
	}

	private watchListing(directory: string): void {
		if (this.directoryWatchers.has(directory)) return;
		const again = () => {
			this.listingDue.soon(directory);
		};
		this.directoryWatchers.set(
			directory,
			followFolder({
				folder: directory,
				changed: again,
				anew: again,
				trouble: this.trouble("tree", directory),
			}),
		);
	}

	/** What is told that `directory` cannot be followed, and that it is again. */
	private trouble(act: FilesAct, directory: string): FollowFailed {
		const said = this.options.unfollowed?.(act, directory);
		return (failure) => {
			if (failure !== undefined)
				this.options.accessFailed?.(act, failure, directory);
			said?.(failure);
		};
	}

	/**
	 * Follow nothing more; done once every look already begun has ended (a
	 * poll's command may be at work in the container when it is asked).
	 */
	async close(): Promise<void> {
		this.closed = true;
		for (const watcher of this.directories.values()) watcher.close();
		this.directories.clear();
		this.due.clear();
		for (const watcher of this.directoryWatchers.values()) watcher.close();
		this.directoryWatchers.clear();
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
		const was = this.known.get(path);
		// What the page has is named, so that only a file that changed is sent;
		// what is no hash (`Look`) is no version of any file. A path not read
		// yet (its name was just given to a buffer) has nothing: what is there
		// now is what a change is told from.
		const unless = was === undefined ? ANY_VERSION : (was ?? "absent");
		// A watched path is a loaded buffer: it was opened, large or not.
		const { read, version } = await this.look(
			this.polled,
			path,
			this.decodings.get(path) ?? DETECT,
			{ atMost: MAX_FILE_BYTES, unless },
		);
		if (away()) return;
		if (was === version) return;
		// Not read is not changed: what the page has is what the next look is
		// told from, so once it can be read, only a real change is said.
		if (read?.kind === "refused" && read.failed) return;
		this.known.set(path, version);
		if (read !== undefined && this.foundAt(path, read))
			this.watch([...this.watched]);
		if (was === undefined || read === undefined) return;
		this.options.onChange({ path, read });
	}

	/** Where the file read by `path` is, kept (`reals`); whether that is news. */
	private foundAt(path: string, read: EditorFileReadWire): boolean {
		if (read.kind !== "text" || read.real === this.reals.get(path))
			return false;
		if (read.real === undefined) this.reals.delete(path);
		else this.reals.set(path, read.real);
		return true;
	}

	private get confirmBytes(): number {
		return (
			this.options.confirmBytes ??
			(this.options.local ? MAX_FILE_BYTES : CONFIRM_REMOTE_BYTES)
		);
	}

	/** Ask `path` of its machine, once: again only when it changed while it was read. */
	private async look(
		at: () => Promise<FilesRuntime>,
		path: string,
		decoding: Decoding,
		ask: FileAsk,
	): Promise<Look> {
		try {
			const runtime = await at();
			const found = await readSettled(runtime, path, ask);
			switch (found.kind) {
				case "absent":
					return { read: { kind: "absent" }, version: null };
				case "directory":
				case "special":
					return {
						read: { kind: "refused", reason: NOT_A_FILE[found.kind] },
						version: found.kind,
					};
				case "refused":
					return failedLook(found.reason);
				case "large":
					return {
						read:
							found.bytes > MAX_FILE_BYTES
								? tooLarge()
								: { kind: "large", bytes: found.bytes },
						version: `large:${String(found.bytes)}`,
					};
				case "same":
					return { read: undefined, version: found.version };
				case "changing":
					return {
						read: {
							kind: "refused",
							reason: "読み込み中に変更されたため開きません",
						},
						version: found.kind,
					};
				case "bytes": {
					const version = versionOf(found.bytes);
					const decoded = decodeFile(found.bytes, decoding);
					if (decoded.kind === "refused") return { read: decoded, version };
					return {
						read: {
							...decoded,
							hash: version,
							...(found.real === undefined ? {} : { real: found.real }),
						},
						version,
					};
				}
			}
		} catch (error: unknown) {
			return failedLook(
				this.failed("file", error, path, "読み込めませんでした"),
			);
		}
	}

	/** The paths at which a change of the file at `path` is told. */
	private namesOf(path: string): readonly string[] {
		const real = this.reals.get(path);
		return real === undefined ? [path] : [path, real];
	}

	private watchDirectory(directory: string): void {
		if (this.directories.has(directory)) return;
		/** The files followed that are in it, or the one at `at`. */
		const inIt = (at?: string) =>
			[...this.watched].filter((path) =>
				this.namesOf(path).some((name) =>
					at === undefined ? posix.dirname(name) === directory : name === at,
				),
			);
		this.directories.set(
			directory,
			followFolder({
				folder: directory,
				changed: (name) => {
					for (const path of inIt(
						name === null ? undefined : posix.join(directory, name),
					))
						this.due.soon(path);
				},
				anew: () => {
					for (const path of inIt()) this.due.soon(path);
				},
				trouble: this.trouble("file", directory),
			}),
		);
	}

	private async pollRound(): Promise<void> {
		if (this.polling) return;
		this.polling = true;
		try {
			const followed: readonly Followed[] = [
				...[...this.watched].map((path) => ({ path, as: "file" }) as const),
				...[...this.followedDirectories].map(
					(path) => ({ path, as: "folder" }) as const,
				),
			];
			const versions = await this.polled().then(
				(at) => versionsBy((asked) => at.exec(asked), followed, MAX_FILE_BYTES),
				() => [],
			);
			// What is not as the page has it, or was not told, is looked at by
			// itself: that look is the one that decides.
			for (const [index, { path, as }] of followed.entries()) {
				const has = (as === "file" ? this.known : this.listed).get(path);
				if (has !== undefined && has === versions[index]) continue;
				await (as === "file" ? this.check(path) : this.checkListing(path));
			}
		} finally {
			this.polling = false;
			this.looked = performance.now();
		}
	}
}

/** What became of the one path of an act. */
function only({ failed }: EditorTreeDoneWire): EditorPathDoneWire {
	const [refused] = failed;
	return refused === undefined
		? { kind: "done" }
		: { kind: "failed", reason: refused.reason };
}

/**
 * Whether `error` is what the file system said of the path. A connection
 * that is gone fails as itself (`ssh.ts`), a disk that does not answer as
 * ETIMEDOUT: neither says anything of it.
 */
function answered(error: unknown): boolean {
	return error instanceof RuntimeFileError && error.code !== "ETIMEDOUT";
}

/** One look at a path: what the page is told, and what the next look is told apart from (`known`). */
interface Look {
	/** `undefined`: the version that was named is still there. */
	readonly read: EditorFileReadWire | undefined;
	/** The hash of the file's bytes, `null` when nothing is there, else what stood in the way. */
	readonly version: string | null;
}

function failedLook(reason: string): Look {
	return {
		read: { kind: "refused", reason, failed: true },
		version: `failed:${reason}`,
	};
}

function tooLarge(): EditorFileReadWire {
	return {
		kind: "refused",
		reason: `${megabytes(MAX_FILE_BYTES)} を超えるため開きません`,
	};
}

/** What a listing is, to tell a change: the version of its names and kinds. */
function listingKey(listing: EditorListingWire): string {
	if (listing.kind === "failed") return `failed:${listing.reason}`;
	return listingVersion(listing.entries);
}
