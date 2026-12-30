/**
 * The Editor's files on the Workspace's machine (`docs/editor.md` "Files on the
 * Workspace's machine"), and what its file tree does with them ("Files: what
 * the tree does with them"): one `EditorFiles` for the machine's, and one for
 * the container's, through its toolchain, which is asked for no listing and no
 * act.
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

/** `docs/editor.md` "Large files". */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;
/**
 * VS Code's limit there (`getLargeFileConfirmationLimit`,
 * `platform/files/common/files.ts`).
 */
export const CONFIRM_REMOTE_BYTES = 10 * 1024 * 1024;
const SETTLE_MS = 100;

/** A write, by its path on the side this `EditorFiles` works on. */
export type FileWriteRequest = Omit<EditorFileWriteWire, "file"> & {
	readonly path: string;
};
export interface FileChange {
	readonly path: string;
	readonly read: EditorFileChangeWire["read"];
}

export interface EditorFilesOptions {
	readonly local: boolean;
	/** Above this a read asks first (`kind: "large"`). */
	readonly confirmBytes?: number;
	readonly pollMs: number;
	onChange(change: FileChange): void;
	onListing?(change: EditorDirectoryChangeWire): void;
	/** A string: why these files have no Trash, which a trash is refused with. */
	readonly trash?: EditorHostPorts["trash"] | string;
	/**
	 * Every failure of a file access here, as it was, whatever else is said of
	 * it: the one place a macOS privacy refusal is told apart. Only for a
	 * Workspace on this Mac.
	 */
	accessFailed?(act: FilesAct, failure: unknown, path: string): void;
	unfollowed?(act: FilesAct, folder: string): FollowFailed;
}

/** What a file access was for: a file (the Editor's) or the file tree. */
export type FilesAct = "file" | "tree";

/** Which tool said it, before what it said. */
const TOOL_PREFIX =
	/^(?:\/bin\/)?(?:sh: (?:(?:line )?\d+: )?|(?:mv|cp|rm|mkdir|ls): )/u;

/** Where nothing names an encoding. */
export const DETECT: Decoding = { fallback: DEFAULT_FALLBACK_ENCODING };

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
	/** As it was last read or written: `Look.version`. */
	private readonly known = new Map<string, string | null>();
	/** As it was last read, or last written. */
	private readonly decodings = new Map<string, Decoding>();
	/** By the path asked, a link: the file's own. */
	private readonly reals = new Map<string, string>();
	private watched = new Set<string>();
	/** Where the last act found the files (`resolve`). */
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
	 * The looks DevHub began by itself, still running: `close` waits for them, so
	 * that no command of theirs is at work where the files are once it is done.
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
	 * Asked for each act of the person's, and held for the polls and watches
	 * after it (`polled`).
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

	lookAgain(): void {
		if (this.poll !== undefined) this.background(this.pollRound());
	}

	/** As `lookAgain`, unless a round ended less than `minMs` ago. */
	arrived(minMs: number): void {
		if (performance.now() - this.looked >= minMs) this.lookAgain();
	}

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

	/**
	 * A workspace edit's, as `rename` and `remove` are: anywhere on the machine.
	 */
	async create(path: string, directory: boolean): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "create", root: "/", path, directory }));
	}

	async rename(from: string, to: string): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "rename", root: "/", from, to }));
	}

	/** A loaded buffer of it hears of it as of any deletion (`E211`). */
	async remove(path: string): Promise<EditorPathDoneWire> {
		return only(await this.act({ kind: "remove", root: "/", paths: [path] }));
	}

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
							(plainReason(result.reason.replace(TOOL_PREFIX, "")) ||
								"失敗しました") +
							(result.left === undefined
								? ""
								: `。途中までのものが ${result.left} に残っています`),
					});
					break;
			}
		return { done, failed };
	}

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
	 * `words`: what a file's failure is said as when DevHub has no plain words
	 * for it, with the machine's beside them.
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

	/**
	 * Renamed away: its going is no deletion, as the page points its buffers at
	 * the new path.
	 */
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

	private trouble(act: FilesAct, directory: string): FollowFailed {
		const said = this.options.unfollowed?.(act, directory);
		return (failure) => {
			if (failure !== undefined)
				this.options.accessFailed?.(act, failure, directory);
			said?.(failure);
		};
	}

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

	private background(look: Promise<void>): void {
		this.looking.add(look);
		void look.finally(() => this.looking.delete(look));
	}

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

	/** Whether where the file is was news (`reals`). */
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

function listingKey(listing: EditorListingWire): string {
	if (listing.kind === "failed") return `failed:${listing.reason}`;
	return listingVersion(listing.entries);
}
