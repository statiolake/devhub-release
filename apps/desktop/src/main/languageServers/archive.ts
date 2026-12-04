/**
 * A language-server package's archives, read and written in Node on this
 * machine: no `tar` or `unzip` is run here (`docs/bundled-binaries.md`).
 *
 * - **Read**: a tar (gzipped or not), a zip (`.zip`, `.vsix`), a lone
 *   gzipped file (`.gz`), or the file itself. Files, directories and
 *   symbolic links; a link must stay inside the package (relative, never
 *   leaving its root). `..`, an absolute path, a device or a zip64 archive
 *   refuses the whole archive, saying which. `.tar.xz`, `.tar.bz2` and
 *   `.tar.zst` are refused: Node reads none of them.
 * - **Written**: an unpacked package as one tar, the same bytes for the
 *   same tree (sorted, owner 0, time 0), gzipped: what is delivered, by
 *   its digest (`deliver.ts`).
 */

import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib";

/** One entry of an archive, its path relative and normalised. */
export type ArchiveEntry =
	| {
			readonly kind: "file";
			readonly path: string;
			readonly bytes: Uint8Array;
			readonly executable: boolean;
	  }
	| { readonly kind: "directory"; readonly path: string }
	| {
			readonly kind: "symlink";
			readonly path: string;
			readonly target: string;
	  };

/** Far past any language server; a bomb stops here. */
const MAX_UNPACKED = 2 * 1024 * 1024 * 1024;
const BLOCK = 512;

/** The safe, normalised relative path of an entry, or why it is refused. */
export function safePath(name: string): string {
	if (name.includes("\0") || name.includes("\\"))
		throw new Error(`"${name}" is not a path DevHub unpacks`);
	if (name.startsWith("/")) throw new Error(`"${name}" is an absolute path`);
	const normal = posix
		.normalize(name)
		.replace(/^\.\//u, "")
		.replace(/\/$/u, "");
	if (normal === ".." || normal.split("/").includes(".."))
		throw new Error(`"${name}" leaves the package's directory`);
	return normal;
}

function safeLink(path: string, target: string): string {
	if (target.startsWith("/"))
		throw new Error(`the link "${path}" points at the absolute path ${target}`);
	const resolved = posix.normalize(posix.join(posix.dirname(path), target));
	if (resolved === ".." || resolved.startsWith("../"))
		throw new Error(`the link "${path}" points out of the package (${target})`);
	return target;
}

// --- tar --------------------------------------------------------------------

function field(header: Uint8Array, start: number, length: number): string {
	const end = header.indexOf(0, start);
	const stop = end === -1 || end > start + length ? start + length : end;
	return new TextDecoder().decode(header.subarray(start, stop));
}

function octal(header: Uint8Array, start: number, length: number): number {
	const text = field(header, start, length).trim();
	if (text === "") return 0;
	if (!/^[0-7]+$/u.test(text))
		throw new Error(`bad number "${text}" in a tar header`);
	return parseInt(text, 8);
}

function paxRecords(bytes: Uint8Array): Record<string, string> {
	const text = new TextDecoder().decode(bytes);
	const records: Record<string, string> = {};
	let at = 0;
	while (at < text.length) {
		const space = text.indexOf(" ", at);
		if (space === -1) break;
		const length = Number(text.slice(at, space));
		if (!Number.isInteger(length) || length <= 0) break;
		const record = text.slice(space + 1, at + length - 1);
		const equals = record.indexOf("=");
		if (equals !== -1)
			records[record.slice(0, equals)] = record.slice(equals + 1);
		at += length;
	}
	return records;
}

/** Every entry of a tar. */
export function readTar(tar: Uint8Array): ArchiveEntry[] {
	const entries: ArchiveEntry[] = [];
	const files = new Map<string, Uint8Array>();
	let offset = 0;
	let longName: string | undefined;
	let longLink: string | undefined;
	let pax: Record<string, string> = {};
	while (offset + BLOCK <= tar.length) {
		const header = tar.subarray(offset, offset + BLOCK);
		if (header.every((byte) => byte === 0)) break;
		const size = octal(header, 124, 12);
		const type = String.fromCharCode(header[156] ?? 0);
		const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
		offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
		if (type === "x") {
			pax = paxRecords(body);
			continue;
		}
		if (type === "g") continue;
		if (type === "L") {
			longName = field(body, 0, body.length);
			continue;
		}
		if (type === "K") {
			longLink = field(body, 0, body.length);
			continue;
		}
		const prefix = field(header, 345, 155);
		const short = field(header, 0, 100);
		const name =
			pax["path"] ?? longName ?? (prefix === "" ? short : `${prefix}/${short}`);
		const link = pax["linkpath"] ?? longLink ?? field(header, 157, 100);
		pax = {};
		longName = undefined;
		longLink = undefined;
		const path = safePath(name);
		if (path === "" || path === ".") continue;
		const mode = octal(header, 100, 8);
		switch (type) {
			case "0":
			case "\0":
			case "7": {
				const bytes = new Uint8Array(body);
				files.set(path, bytes);
				entries.push({
					kind: "file",
					path,
					bytes,
					executable: (mode & 0o111) !== 0,
				});
				break;
			}
			case "5":
				entries.push({ kind: "directory", path });
				break;
			case "2":
				entries.push({ kind: "symlink", path, target: safeLink(path, link) });
				break;
			case "1": {
				const source = files.get(safePath(link));
				if (source === undefined)
					throw new Error(
						`the hard link "${path}" names ${link}, which is not before it`,
					);
				entries.push({
					kind: "file",
					path,
					bytes: source,
					executable: (mode & 0o111) !== 0,
				});
				break;
			}
			default:
				throw new Error(
					`"${name}" is a kind of entry DevHub does not unpack (tar type ${type})`,
				);
		}
	}
	return entries;
}

// --- zip --------------------------------------------------------------------

/** Every entry of a zip: stored or deflated, no zip64. */
export function readZip(zip: Uint8Array): ArchiveEntry[] {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	let end = -1;
	for (
		let at = zip.length - 22;
		at >= Math.max(0, zip.length - 22 - 65_535);
		at--
	) {
		if (view.getUint32(at, true) === 0x06054b50) {
			end = at;
			break;
		}
	}
	if (end === -1)
		throw new Error("it is not a zip archive (no end of central directory)");
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	if (count === 0xffff || at === 0xffffffff)
		throw new Error("it is a zip64 archive, which DevHub does not unpack");
	const entries: ArchiveEntry[] = [];
	let total = 0;
	for (let index = 0; index < count; index++) {
		if (view.getUint32(at, true) !== 0x02014b50)
			throw new Error("its central directory is damaged");
		const method = view.getUint16(at + 10, true);
		const compressed = view.getUint32(at + 20, true);
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLength = view.getUint16(at + 32, true);
		const external = view.getUint32(at + 38, true);
		const local = view.getUint32(at + 42, true);
		const name = new TextDecoder().decode(
			zip.subarray(at + 46, at + 46 + nameLength),
		);
		at += 46 + nameLength + extraLength + commentLength;
		const path = safePath(name);
		if (path === "" || path === ".") continue;
		if (name.endsWith("/")) {
			entries.push({ kind: "directory", path });
			continue;
		}
		if (view.getUint32(local, true) !== 0x04034b50)
			throw new Error(`the entry "${name}" is damaged`);
		const start =
			local +
			30 +
			view.getUint16(local + 26, true) +
			view.getUint16(local + 28, true);
		const raw = zip.subarray(start, start + compressed);
		let bytes: Uint8Array;
		if (method === 0) bytes = new Uint8Array(raw);
		else if (method === 8)
			bytes = new Uint8Array(
				inflateRawSync(raw, { maxOutputLength: MAX_UNPACKED }),
			);
		else
			throw new Error(
				`the entry "${name}" is compressed by method ${String(method)}, which DevHub does not read`,
			);
		total += bytes.length;
		if (total > MAX_UNPACKED) throw new Error("it unpacks to more than 2 GiB");
		const unixMode = external >>> 16;
		if ((unixMode & 0o170000) === 0o120000) {
			entries.push({
				kind: "symlink",
				path,
				target: safeLink(path, new TextDecoder().decode(bytes)),
			});
		} else {
			entries.push({
				kind: "file",
				path,
				bytes,
				executable: (unixMode & 0o111) !== 0,
			});
		}
	}
	return entries;
}

// --- by name ----------------------------------------------------------------

/**
 * What a downloaded file named `name` unpacks to (mason's `std.unpack`): a
 * tar's or a zip's entries, a `.gz`'s one file without the suffix, or the
 * file itself.
 */
export function unpackDownload(
	name: string,
	bytes: Uint8Array,
): ArchiveEntry[] {
	const base = posix.basename(name);
	const gunzip = (): Uint8Array =>
		new Uint8Array(gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED }));
	if (/\.(?:tar\.gz|tgz)$/u.test(base)) return readTar(gunzip());
	if (/\.tar$/u.test(base)) return readTar(bytes);
	if (/\.(?:zip|vsix)$/u.test(base)) return readZip(bytes);
	const unreadable = unreadableArchive(base);
	if (unreadable !== undefined) throw new Error(unreadable);
	if (/\.gz$/u.test(base)) {
		return [
			{
				kind: "file",
				path: base.slice(0, -3),
				bytes: gunzip(),
				executable: false,
			},
		];
	}
	return [{ kind: "file", path: base, bytes, executable: false }];
}

/** Why DevHub cannot unpack a download named `name`, or undefined when it can. */
export function unreadableArchive(name: string): string | undefined {
	const base = posix.basename(name);
	return /\.(?:tar\.xz|txz|tar\.bz2|tbz2?|tar\.zst|xz|bz2|zst|7z)$/u.test(base)
		? `${base} is compressed in a way Node cannot read (xz, bzip2, zstd or 7z), so DevHub does not unpack it`
		: undefined;
}

/** Write `entries` under `directory`. */
export function writeEntries(
	directory: string,
	entries: readonly ArchiveEntry[],
): void {
	mkdirSync(directory, { recursive: true });
	/** Refuse a path that would be written through a link already there. */
	const throughLink = (relative: string): void => {
		const parts = relative.split("/");
		for (let index = 1; index <= parts.length; index++) {
			const ancestor = join(directory, ...parts.slice(0, index));
			let isLink = false;
			try {
				isLink = lstatSync(ancestor).isSymbolicLink();
			} catch {
				return; // Not there yet: nothing below it is either.
			}
			if (isLink)
				throw new Error(
					`"${relative}" would be written through the link ${parts.slice(0, index).join("/")}`,
				);
		}
	};
	// Links last, so no file or directory is ever written through one.
	const ordered = [
		...entries.filter((entry) => entry.kind !== "symlink"),
		...entries.filter((entry) => entry.kind === "symlink"),
	];
	for (const entry of ordered) {
		throughLink(entry.path);
		const path = join(directory, entry.path);
		switch (entry.kind) {
			case "directory":
				mkdirSync(path, { recursive: true });
				break;
			case "file":
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, entry.bytes, {
					mode: entry.executable ? 0o755 : 0o644,
				});
				break;
			case "symlink":
				mkdirSync(dirname(path), { recursive: true });
				symlinkSync(entry.target, path);
				break;
		}
	}
}

// --- the delivered tar ---------------------------------------------------------

function header(
	name: string,
	type: string,
	size: number,
	mode: number,
	link = "",
): Uint8Array {
	const block = new Uint8Array(BLOCK);
	const put = (text: string, start: number, length: number): void => {
		block.set(new TextEncoder().encode(text).subarray(0, length), start);
	};
	const number = (value: number, start: number, length: number): void => {
		put(`${value.toString(8).padStart(length - 1, "0")}\0`, start, length);
	};
	put(name, 0, 100);
	number(mode, 100, 8);
	number(0, 108, 8);
	number(0, 116, 8);
	number(size, 124, 12);
	number(0, 136, 12);
	put("        ", 148, 8);
	put(type, 156, 1);
	put(link, 157, 100);
	put("ustar\x0000", 257, 8);
	let sum = 0;
	for (const byte of block) sum += byte;
	put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
	return block;
}

function padded(bytes: Uint8Array): Uint8Array[] {
	const rest = bytes.length % BLOCK;
	return rest === 0 ? [bytes] : [bytes, new Uint8Array(BLOCK - rest)];
}

function paxHeader(records: Record<string, string>): Uint8Array[] {
	const body = Object.entries(records)
		.map(([key, value]) => {
			const record = ` ${key}=${value}\n`;
			const bytes = Buffer.byteLength(record);
			// The length counts its own digits.
			let length = bytes + String(bytes).length;
			while (bytes + String(length).length !== length)
				length = bytes + String(length).length;
			return `${String(length)}${record}`;
		})
		.join("");
	const bytes = new TextEncoder().encode(body);
	return [header("././@PaxHeader", "x", bytes.length, 0o644), ...padded(bytes)];
}

/** `directory`'s tree as one tar, the same bytes for the same tree. */
export function treeTar(directory: string): Uint8Array {
	const parts: Uint8Array[] = [];
	const visit = (relative: string): void => {
		const names = readdirSync(join(directory, relative)).sort();
		for (const name of names) {
			const path = relative === "" ? name : `${relative}/${name}`;
			const full = join(directory, path);
			const stat = lstatSync(full);
			const records: Record<string, string> = {};
			const shortName =
				Buffer.byteLength(path) < 100 ? path : "devhub-long-name";
			if (shortName !== path) records["path"] = path;
			if (stat.isSymbolicLink()) {
				const target = readlinkSync(full);
				if (Buffer.byteLength(target) >= 100) records["linkpath"] = target;
				if (Object.keys(records).length > 0) parts.push(...paxHeader(records));
				parts.push(
					header(
						shortName,
						"2",
						0,
						0o777,
						Buffer.byteLength(target) < 100 ? target : "",
					),
				);
			} else if (stat.isDirectory()) {
				if (Object.keys(records).length > 0) parts.push(...paxHeader(records));
				parts.push(header(shortName, "5", 0, 0o755));
				visit(path);
			} else if (stat.isFile()) {
				const bytes = new Uint8Array(readFileSync(full));
				if (Object.keys(records).length > 0) parts.push(...paxHeader(records));
				parts.push(
					header(
						shortName,
						"0",
						bytes.length,
						(stat.mode & 0o111) !== 0 ? 0o755 : 0o644,
					),
					...padded(bytes),
				);
			} else {
				throw new Error(`${full} is not a file, a directory or a link`);
			}
		}
	};
	visit("");
	parts.push(new Uint8Array(BLOCK * 2));
	return new Uint8Array(Buffer.concat(parts));
}

/** A tar, gzipped. */
export function gzip(bytes: Uint8Array): Uint8Array {
	return new Uint8Array(gzipSync(bytes));
}

/** Make a file executable (a package's bin). */
export function makeExecutable(path: string): void {
	chmodSync(path, 0o755);
}
