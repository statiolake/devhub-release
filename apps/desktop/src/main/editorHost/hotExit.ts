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
 * changes dropped). A backup is written at once, atomically (a `.part`
 * written chunk by chunk, synced, renamed over it, mode 0600); the page
 * decides how often, by the buffer's size. What is kept is also held here,
 * for a reloaded page (`get`). A Workspace closed with its changes
 * discarded drops its directory (`drop`).
 *
 * The first format (one JSON file per Workspace, version 1) is read once at
 * startup, written out as backups, and deleted only when every one of them
 * is written.
 *
 * The texts are the person's unsaved work: nothing here logs them, and no
 * error names what a record held.
 */

import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { join } from "node:path";
import type {
	EditorBackupWire,
	EditorHotExitBufferWire,
} from "../../ipc/contract.js";
import { isTextEncoding, type TextEncoding } from "../../model/textEncoding.js";

export const HOT_EXIT_DIRECTORY = "editor-hot-exit";
const SUFFIX = ".backup";

/**
 * A backup's first line. Version 3 may say `on` (a container file's);
 * a version-2 backup is read (it has none), and an older DevHub sets a
 * version-3 one aside rather than restore a container's path on the machine.
 * Version 4 says the buffer's encoding; one of 2 or 3 was written when the
 * Editor read UTF-8 alone, and is read as UTF-8.
 */
interface Header {
	readonly version: 2 | 3 | 4;
	/** The Workspace's `sessionKey`. */
	readonly key: string;
	readonly number: number;
	readonly kind: "file" | "untitled";
	readonly path?: string;
	readonly on?: "toolchain";
	readonly base: string | null;
	readonly bom: boolean;
	/** Version 4's. */
	readonly encoding?: TextEncoding;
	readonly cursor: { readonly lineNumber: number; readonly column: number };
	/** The text's length, in UTF-16 code units: a file cut short is not one. */
	readonly length: number;
	/** When it was written (ms since the epoch). */
	readonly savedAt: number;
}

/** One kept buffer: what it is, and its text as the chunks it came in. */
interface Kept {
	readonly record: Omit<EditorHotExitBufferWire, "text">;
	readonly chunks: readonly string[];
}

export class EditorHotExit {
	readonly directory: string;
	private readonly kept = new Map<string, Map<number, Kept>>();
	/** Why files could not be read, said once at startup. */
	readonly refused: string | undefined;

	constructor(userData: string) {
		this.directory = join(userData, HOT_EXIT_DIRECTORY);
		this.refused = this.load();
	}

	/** The Workspace's kept buffers, by number (none: an empty list). */
	get(key: string): readonly EditorHotExitBufferWire[] {
		const buffers = this.kept.get(key);
		if (buffers === undefined) return [];
		return [...buffers.values()]
			.sort((a, b) => a.record.number - b.record.number)
			.map(({ record, chunks }) => ({ ...record, text: chunks.join("") }));
	}

	/** A modified buffer as it is now: kept, and written at once. */
	backup(key: string, backup: EditorBackupWire): void {
		const { chunks, ...record } = backup;
		this.write(key, record, chunks);
		let buffers = this.kept.get(key);
		if (buffers === undefined) {
			buffers = new Map();
			this.kept.set(key, buffers);
		}
		buffers.set(record.number, { record, chunks });
	}

	/** Buffer `number` no longer needs keeping: its backup goes. */
	discard(key: string, number: number): void {
		const buffers = this.kept.get(key);
		buffers?.delete(number);
		if (buffers?.size === 0) this.kept.delete(key);
		rmSync(this.fileOf(key, number), { force: true });
		this.removeFolderIfEmpty(key);
	}

	/**
	 * The Workspace was closed with its changes discarded: its backups go.
	 * A file moved aside as unreadable stays, as it was said to.
	 */
	drop(key: string): void {
		this.kept.delete(key);
		const folder = this.folderOf(key);
		if (!existsSync(folder)) return;
		for (const name of readdirSync(folder))
			if (name.endsWith(SUFFIX) || name.endsWith(`${SUFFIX}.part`))
				rmSync(join(folder, name), { force: true });
		this.removeFolderIfEmpty(key);
	}

	/** The Workspace's folder, once nothing is in it (an unreadable file moved aside keeps it). */
	private removeFolderIfEmpty(key: string): void {
		const folder = this.folderOf(key);
		if (existsSync(folder) && readdirSync(folder).length === 0)
			rmdirSync(folder);
	}

	private folderOf(key: string): string {
		const name = createHash("sha256").update(key, "utf8").digest("hex");
		return join(this.directory, name.slice(0, 32));
	}

	private fileOf(key: string, number: number): string {
		return join(this.folderOf(key), `${String(number)}${SUFFIX}`);
	}

	private write(
		key: string,
		record: Omit<EditorHotExitBufferWire, "text">,
		chunks: readonly string[],
	): void {
		const folder = this.folderOf(key);
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const header: Header = {
			version: 4,
			key,
			number: record.number,
			kind: record.kind,
			...(record.path === undefined ? {} : { path: record.path }),
			...(record.on === undefined ? {} : { on: record.on }),
			base: record.base,
			bom: record.bom,
			encoding: record.encoding,
			cursor: record.cursor,
			length: chunks.reduce((n, chunk) => n + chunk.length, 0),
			savedAt: Date.now(),
		};
		const path = this.fileOf(key, record.number);
		const part = `${path}.part`;
		const fd = openSync(part, "w", 0o600);
		try {
			writeSync(fd, `${JSON.stringify(header)}\n`);
			for (const chunk of chunks) writeSync(fd, chunk);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(part, path);
	}

	/**
	 * Every Workspace's backups, and the first format's files moved into
	 * them; a file that is not sound is moved aside and said.
	 */
	private load(): string | undefined {
		if (!existsSync(this.directory)) return undefined;
		const refused: string[] = [];
		const aside = (path: string, error: unknown) => {
			const to = `${path}.unreadable-${String(Date.now())}`;
			renameSync(path, to);
			refused.push(
				`${path} を読めませんでした (${error instanceof Error ? error.message : String(error)})。${to} に移しました。`,
			);
		};
		const names = readdirSync(this.directory);
		for (const name of names) {
			const path = join(this.directory, name);
			if (!/^[0-9a-f]{32}$/u.test(name) || !statSync(path).isDirectory())
				continue;
			for (const file of readdirSync(path)) {
				const one = join(path, file);
				// A write cut off by the quit: the backup before it stands.
				if (file.endsWith(`${SUFFIX}.part`)) {
					rmSync(one, { force: true });
					continue;
				}
				if (!file.endsWith(SUFFIX)) continue;
				try {
					const { key, record, text } = parseBackup(readFileSync(one, "utf8"));
					if (this.fileOf(key, record.number) !== one)
						throw new Error("it is not the file of the buffer it names");
					this.keep(key, record, text);
				} catch (error: unknown) {
					aside(one, error);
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
				aside(path, error);
				continue;
			}
			try {
				for (const buffer of stored.buffers) {
					const { text, ...record } = buffer;
					// A backup written since (by this format) is newer.
					if (this.kept.get(stored.key)?.has(record.number)) continue;
					this.write(stored.key, record, [text]);
					this.keep(stored.key, record, text);
				}
			} catch (error: unknown) {
				// Kept as it is, to be moved again at the next start.
				refused.push(
					`${path} をバックアップとして書き出せませんでした (${error instanceof Error ? error.message : String(error)})。そのまま残しています。`,
				);
				continue;
			}
			rmSync(path);
		}
		return refused.length === 0
			? undefined
			: `The Editor's unsaved buffers: ${refused.join(" ")}`;
	}

	private keep(
		key: string,
		record: Omit<EditorHotExitBufferWire, "text">,
		text: string,
	): void {
		let buffers = this.kept.get(key);
		if (buffers === undefined) {
			buffers = new Map();
			this.kept.set(key, buffers);
		}
		buffers.set(record.number, { record, chunks: [text] });
	}

	/** Where the first format kept a Workspace's buffers. */
	private firstFormatFileOf(key: string): string {
		const name = createHash("sha256").update(key, "utf8").digest("hex");
		return join(this.directory, `${name.slice(0, 32)}.json`);
	}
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
	const h = value as Partial<Header> | null;
	if (
		typeof h !== "object" ||
		h === null ||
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
		{ ...h, ...(h.version === 4 ? {} : { encoding: "utf-8" }), text },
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
		typeof v !== "object" ||
		v === null ||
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
				typeof one === "object" && one !== null
					? { ...one, encoding: "utf-8" }
					: one,
			),
		),
	};
}

/** A backup the page sent, checked: what `hotExitBuffers` checks, the chunks strings. */
export function hotExitBackup(value: unknown): EditorBackupWire {
	const v = value as Partial<EditorBackupWire> | null;
	if (
		typeof v !== "object" ||
		v === null ||
		!Array.isArray(v.chunks) ||
		!v.chunks.every((chunk: unknown) => typeof chunk === "string")
	)
		throw new Error("the Editor's unsaved buffer is not one");
	const { chunks, ...rest } = v;
	const [checked] = hotExitBuffers([{ ...rest, text: "" }]);
	const { text: _text, ...record } = checked;
	return { ...record, chunks };
}

/**
 * Buffers as hot exit keeps them (a first-format file, a header), checked.
 * A record that is not one is refused as a whole, by its place in the list
 * only: its text is never named.
 */
export function hotExitBuffers(value: unknown): EditorHotExitBufferWire[] {
	if (!Array.isArray(value))
		throw new Error("the Editor's unsaved buffers are not a list");
	return value.map((one: unknown, index) => {
		const r = one as Partial<EditorHotExitBufferWire> | null;
		const cursor = r?.cursor;
		if (
			typeof r !== "object" ||
			r === null ||
			!positive(r.number) ||
			(r.kind !== "file" && r.kind !== "untitled") ||
			(r.kind === "file"
				? typeof r.path !== "string" || !r.path.startsWith("/")
				: r.path !== undefined) ||
			(r.on !== undefined && (r.on !== "toolchain" || r.kind !== "file")) ||
			typeof r.text !== "string" ||
			(r.base !== null && typeof r.base !== "string") ||
			typeof r.bom !== "boolean" ||
			!isTextEncoding(r.encoding) ||
			typeof cursor !== "object" ||
			cursor === null ||
			!positive(cursor.lineNumber) ||
			!positive(cursor.column)
		)
			throw new Error(
				`the Editor's unsaved buffer ${String(index + 1)} is not one`,
			);
		return {
			number: r.number,
			kind: r.kind,
			...(r.kind === "file" ? { path: r.path } : {}),
			...(r.on === "toolchain" ? { on: r.on } : {}),
			text: r.text,
			base: r.base,
			bom: r.bom,
			encoding: r.encoding,
			cursor: { lineNumber: cursor.lineNumber, column: cursor.column },
		};
	});
}

function positive(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}
