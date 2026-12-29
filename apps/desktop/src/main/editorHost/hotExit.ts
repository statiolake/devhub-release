/**
 * Hot exit (`docs/editor.md` "Hot exit"): each Workspace's
 * modified buffers, kept so they survive a restart of DevHub and a reload of
 * the Editor page (`:restart`), as VS Code's working-copy backups.
 *
 * One backup file per buffer: `<userData>/editor-hot-exit/<workspace>/<n>.backup`,
 * the directory named by a hash of the Workspace's `sessionKey`, the file by
 * the buffer's number. A file is a header line, the JSON of what the buffer
 * is (`Header`: the Workspace's key, so a file is only ever read back for
 * its own Workspace; the buffer's number, kind and path; the hash of the disk
 * version it was read at; its encoding and BOM; its cursor; the text's length, so a file
 * cut short is told; when it was written), then the text itself.
 *
 * The page sends a buffer when it changed (`backup`, its text as the
 * model's snapshot chunks: no one string of it is made on either side), and
 * says when one no longer needs keeping (`discard`: written, undone, its
 * changes dropped). A backup is written at once, whole or not at all
 * (`writeChunksAtomic`); the page
 * decides how often, by the buffer's size. What is kept is also held here,
 * for a reloaded page (`get`), written or not. A Workspace closed with its changes
 * discarded drops its directory (`drop`).
 *
 * The first format (one JSON file per Workspace, version 1) is read once at
 * startup, written out as backups, and deleted only when every one of them
 * is written.
 *
 * The texts are the person's unsaved work: nothing here logs them, and no
 * error names what a record held.
 */

import { UNSAVED } from "../../model/editorSession.js";
import type { MachineFolder } from "../../model/machineId.js";
import { isSha256Hex, sha256Hex } from "../../model/sha256.js";
import { isRecord } from "../../model/record.js";
import { Refusal } from "../../model/refusal.js";
import {
	type FileSaid,
	unopenedFile,
	unwrittenFile,
} from "../storage/fileSaid.js";
import {
	isLeftAsItIs,
	isStaged,
	removeFile,
	whyUnwritten,
	writeChunksAtomic,
} from "../../model/atomicFile.js";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import {
	type EditorBackupWire,
	type EditorHotExitBufferWire,
	hotExitBuffers,
} from "../../ipc/editorHotExit.js";
import {
	fileMoved,
	fileOfStored,
	storedFile,
	type StoredFile,
} from "../../model/editorSessionFile.js";
import { goneOnUnread, refuseNewer } from "../storage/jsonFile.js";
import { sessionKey } from "./session.js";

export const HOT_EXIT_DIRECTORY = "editor-hot-exit";
const SUFFIX = ".backup";
/** The version of a backup this DevHub writes (`Header`). */
const VERSION = 4;

/**
 * A backup's first line. Version 3 may say `on` (a container file's);
 * a version-2 backup is read (it has none), and an older DevHub sets a
 * version-3 one aside rather than restore a container's path on the machine.
 * Version 4 says the buffer's encoding; one of 2 or 3 was written when the
 * Editor read UTF-8 alone, and is read as UTF-8.
 */
interface Header
	extends StoredFile,
		Pick<
			EditorHotExitBufferWire,
			"number" | "kind" | "base" | "bom" | "cursor"
		>,
		// Version 4's.
		Partial<Pick<EditorHotExitBufferWire, "encoding">> {
	readonly version: 2 | 3 | 4;
	/** The Workspace's `sessionKey`. */
	readonly key: string;
	/** The text's length, in UTF-16 code units: a file cut short is not one. */
	readonly length: number;
	/** When it was written (ms since the epoch). */
	readonly savedAt: number;
}

/** What a Workspace's texts are kept under: its key may be a path of any length. */
const NAME_LENGTH = 32;
const nameOf = (key: string): string => sha256Hex(key, NAME_LENGTH);

/** One kept buffer: what it is, and its text as the chunks it came in. */
interface Kept {
	readonly record: Omit<EditorHotExitBufferWire, "text">;
	readonly chunks: readonly string[];
}

export class EditorHotExit {
	readonly directory: string;
	private readonly kept = new Map<string, Map<number, Kept>>();
	/** Why files could not be read, said once at startup. */
	readonly refused: readonly FileSaid[];

	constructor(userData: string) {
		this.directory = join(userData, HOT_EXIT_DIRECTORY);
		this.refused = this.load();
	}

	/** The Workspace's kept buffers, by number (none: an empty list). */
	get(key: string): readonly EditorHotExitBufferWire[] {
		return this.inOrder(key).map(({ record, chunks }) => ({
			...record,
			text: chunks.join(""),
		}));
	}

	/** What each of the Workspace's kept buffers is, by number. */
	records(key: string): readonly Kept["record"][] {
		return this.inOrder(key).map(({ record }) => record);
	}

	private inOrder(key: string): readonly Kept[] {
		return [...(this.kept.get(key)?.values() ?? [])].sort(
			(a, b) => a.record.number - b.record.number,
		);
	}

	/** A modified buffer as it is now: kept, and written at once; thrown when it could not be, the backup before it as it was. */
	backup(key: string, backup: EditorBackupWire): void {
		const { chunks, ...record } = backup;
		this.keep(key, record, chunks);
		this.write(key, record, chunks);
	}

	/** Buffer `number` no longer needs keeping: its backup goes. */
	discard(key: string, number: number): void {
		const buffers = this.kept.get(key);
		buffers?.delete(number);
		if (buffers?.size === 0) this.kept.delete(key);
		removeFile(this.fileOf(key, number));
		this.removeFolderIfEmpty(key);
	}

	/**
	 * The Workspace's folder went from one place to another: its backups go
	 * along, beside any there are there. Each is written there before it goes
	 * here; thrown when one could not be, and that one stays.
	 */
	move(from: MachineFolder, to: MachineFolder): void {
		const key = sessionKey(from);
		const there = sessionKey(to);
		if (key === there) return;
		for (const [number, { record, chunks }] of [
			...(this.kept.get(key) ?? []),
		]) {
			const taken = this.kept.get(there);
			const free = taken?.has(number) ? Math.max(...taken.keys()) + 1 : number;
			this.backup(there, {
				...record,
				number: free,
				...(record.file === undefined
					? {}
					: { file: fileMoved(record.file, from.root, to.root) }),
				chunks,
			});
			this.discard(key, number);
		}
	}

	/**
	 * The Workspace was closed with its changes discarded: its backups go.
	 * A file moved aside as unreadable stays, as it was said to, and so does a newer DevHub's.
	 */
	drop(key: string): void {
		this.kept.delete(key);
		const folder = this.folderOf(key);
		if (!existsSync(folder)) return;
		for (const name of readdirSync(folder))
			if (name.endsWith(SUFFIX) || isLeft(name)) removeFile(join(folder, name));
		this.removeFolderIfEmpty(key);
	}

	/** The Workspace's folder, once nothing is in it (an unreadable file moved aside keeps it). */
	private removeFolderIfEmpty(key: string): void {
		const folder = this.folderOf(key);
		if (existsSync(folder) && readdirSync(folder).length === 0)
			rmdirSync(folder);
	}

	private folderOf(key: string): string {
		return join(this.directory, nameOf(key));
	}

	private fileOf(key: string, number: number): string {
		return join(this.folderOf(key), `${String(number)}${SUFFIX}`);
	}

	private write(
		key: string,
		record: Omit<EditorHotExitBufferWire, "text">,
		chunks: readonly string[],
	): void {
		const path = this.fileOf(key, record.number);
		if (isLeftAsItIs(path))
			throw new Refusal(
				`${path} is a newer DevHub's or could not be opened, and is left as it is, so this buffer is not kept`,
				`${UNSAVED}の控えを書けませんでした。${path} に、この DevHub では読めない控えが残っています。いまの変更はファイルに保存してください。`,
			);
		const header: Header = {
			version: VERSION,
			key,
			number: record.number,
			kind: record.kind,
			...storedFile(record.file),
			base: record.base,
			bom: record.bom,
			encoding: record.encoding,
			cursor: record.cursor,
			length: chunks.reduce((n, chunk) => n + chunk.length, 0),
			savedAt: Date.now(),
		};
		writeChunksAtomic(path, [`${JSON.stringify(header)}\n`, ...chunks]);
	}

	/**
	 * Every Workspace's backups, and the first format's files moved into
	 * them; a file that is not sound is moved aside and said, a newer DevHub's
	 * left and said.
	 */
	private load(): readonly FileSaid[] {
		if (!existsSync(this.directory)) return [];
		const refused: FileSaid[] = [];
		const without = (path: string, error: unknown) => {
			refused.push(
				goneOnUnread(
					path,
					error,
					`そのファイルにあった、エディタで${UNSAVED}は復元していません`,
				),
			);
		};
		const names = readdirSync(this.directory);
		for (const name of names) {
			const path = join(this.directory, name);
			if (!isSha256Hex(name, NAME_LENGTH)) continue;
			let kept: readonly string[];
			try {
				if (!statSync(path).isDirectory()) continue;
				kept = readdirSync(path);
			} catch (error: unknown) {
				// One Workspace's, which costs no other its own.
				refused.push(
					unopenedFile(
						path,
						error,
						`そのフォルダにある、エディタで${UNSAVED}は復元していません`,
					),
				);
				continue;
			}
			for (const file of kept) {
				const one = join(path, file);
				// A write cut off by the quit: the backup before it stands.
				if (isLeft(file)) {
					rmSync(one, { force: true });
					continue;
				}
				if (!file.endsWith(SUFFIX)) continue;
				try {
					const { key, record, text } = parseBackup(readFileSync(one, "utf8"));
					if (this.fileOf(key, record.number) !== one)
						throw new Error("it is not the file of the buffer it names");
					this.keep(key, record, [text]);
				} catch (error: unknown) {
					without(one, error);
				}
			}
		}
		// The first format: one JSON file per Workspace.
		for (const name of names) {
			if (!name.endsWith(".json")) continue;
			const path = join(this.directory, name);
			let stored: FirstFormat;
			try {
				stored = parseFirstFormat(readFileSync(path, "utf8"));
				if (this.firstFormatFileOf(stored.key) !== path)
					throw new Error("it is not the file of the Workspace it names");
			} catch (error: unknown) {
				without(path, error);
				continue;
			}
			try {
				for (const buffer of stored.buffers) {
					const { text, ...record } = buffer;
					// A backup written since (by this format) is newer.
					if (this.kept.get(stored.key)?.has(record.number)) continue;
					this.write(stored.key, record, [text]);
					this.keep(stored.key, record, [text]);
				}
			} catch (error: unknown) {
				// Kept as it is, to be moved again at the next start.
				refused.push(
					unwrittenFile(
						this.directory,
						whyUnwritten(error),
						`エディタで${UNSAVED}は復元していませんが、${path} に残っています。次に起動したときに、もう一度復元します。`,
					),
				);
				continue;
			}
			rmSync(path);
		}
		return refused;
	}

	private keep(
		key: string,
		record: Omit<EditorHotExitBufferWire, "text">,
		chunks: readonly string[],
	): void {
		let buffers = this.kept.get(key);
		if (buffers === undefined) {
			buffers = new Map();
			this.kept.set(key, buffers);
		}
		buffers.set(record.number, { record, chunks });
	}

	/** Where the first format kept a Workspace's buffers. */
	private firstFormatFileOf(key: string): string {
		return join(this.directory, `${nameOf(key)}.json`);
	}
}

/** What a write that never ended left (`.part`: an earlier DevHub's). */
function isLeft(name: string): boolean {
	return isStaged(name) || name.endsWith(`${SUFFIX}.part`);
}

/** A backup file: its header, checked, and its text, whole. */
function parseBackup(raw: string): {
	key: string;
	record: Omit<EditorHotExitBufferWire, "text">;
	text: string;
} {
	const end = raw.indexOf("\n");
	if (end < 0) throw new Error("it has no header");
	let value: unknown;
	try {
		value = JSON.parse(raw.slice(0, end));
	} catch {
		throw new Error("its header is not JSON");
	}
	refuseNewer(value, VERSION);
	const h = value as Partial<Header> | null;
	if (
		!isRecord(h) ||
		(h.version !== 2 && h.version !== 3 && h.version !== 4) ||
		(h.version === 2 && h.on !== undefined) ||
		(h.version !== 4 && h.encoding !== undefined) ||
		typeof h.key !== "string" ||
		typeof h.length !== "number"
	)
		throw new Error("it is not version 2, 3 or 4 of an Editor backup");
	const text = raw.slice(end + 1);
	if (text.length !== h.length)
		throw new Error("its text is not as long as its header says");
	const [checked] = hotExitBuffers([
		{
			...h,
			file: fileOfStored(h),
			...(h.version === 4 ? {} : { encoding: "utf-8" }),
			text,
		},
	]);
	const { text: _text, ...record } = checked;
	return { key: h.key, record, text };
}

interface FirstFormat {
	readonly version: 1;
	readonly key: string;
	readonly buffers: readonly EditorHotExitBufferWire[];
}

function parseFirstFormat(raw: string): FirstFormat {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error("it is not JSON");
	}
	const v = value as Partial<FirstFormat> | null;
	if (
		!isRecord(v) ||
		v.version !== 1 ||
		typeof v.key !== "string" ||
		!Array.isArray(v.buffers)
	)
		throw new Error("it is not version 1 of the Editor's unsaved buffers");
	// The first format was written when the Editor read UTF-8 alone.
	return {
		version: 1,
		key: v.key,
		buffers: hotExitBuffers(
			v.buffers.map((one: unknown) =>
				isRecord(one)
					? { ...one, file: fileOfStored(one), encoding: "utf-8" }
					: one,
			),
		),
	};
}
