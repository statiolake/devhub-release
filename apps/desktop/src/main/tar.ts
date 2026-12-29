/**
 * A tar's entries, read as it says them and written: what DevHub unpacks and
 * packs here goes through Node, and no `tar` is run
 * (`docs/bundled-binaries.md`). Which kinds of entry are taken is its caller's
 * (`extensions/tgz.ts`, `languageServers/archive.ts`, and the build's
 * `scripts/fetch-binaries.mjs`, which imports this file as it is).
 */

import { posix } from "node:path";
import { goesUp } from "../model/pathNames.ts";
import { isWhole } from "../model/wholeNumber.ts";

/** A tar is made of blocks of so many bytes. */
export const BLOCK = 512;

export interface TarRecord {
	/** As the archive spells it: `safePath` makes it a path. */
	readonly name: string;
	/** What a link points at. */
	readonly link: string;
	/** The header's type: `0` a file, `5` a directory, `2` a symbolic link ... */
	readonly type: string;
	readonly executable: boolean;
	/** A view of the archive's own bytes. */
	readonly body: Uint8Array;
}

/** The safe, normalised relative path of an entry, or why it is refused. */
export function safePath(name: string): string {
	if (name.includes("\0") || name.includes("\\"))
		throw new Error(`"${name}" is not a path DevHub unpacks`);
	if (name.startsWith("/")) throw new Error(`"${name}" is an absolute path`);
	const normal = posix
		.normalize(name)
		.replace(/^\.\//u, "")
		.replace(/\/$/u, "");
	if (goesUp(normal))
		throw new Error(`"${name}" leaves the archive's directory`);
	return normal;
}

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

/** A pax header's records, `<length> <key>=<value>\\n` each, the length in bytes. */
function paxRecords(bytes: Uint8Array): Record<string, string> {
	const records: Record<string, string> = {};
	let at = 0;
	while (at < bytes.length) {
		const space = bytes.indexOf(0x20, at);
		if (space === -1) break;
		const length = Number(new TextDecoder().decode(bytes.subarray(at, space)));
		if (!isWhole(length, 1)) break;
		const record = new TextDecoder().decode(
			bytes.subarray(space + 1, at + length - 1),
		);
		const equals = record.indexOf("=");
		if (equals !== -1)
			records[record.slice(0, equals)] = record.slice(equals + 1);
		at += length;
	}
	return records;
}

/** A regular file of an archive. */
export interface TarFile {
	/** Relative, `/`-separated, normalised. */
	readonly path: string;
	readonly bytes: Uint8Array;
	readonly executable: boolean;
}

/**
 * Every entry of `tar`, in order, long names (GNU's, pax's) put on the entry
 * they are of. A pax header is refused with `noPax`, its sentence, where one
 * is given. It returns where the entries end.
 */
export function* tarRecords(
	tar: Uint8Array,
	noPax?: string,
): Generator<TarRecord, number> {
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
		if (body.length !== size) throw new Error("the archive is cut off");
		offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
		if (type === "x" || type === "g") {
			if (noPax !== undefined) throw new Error(noPax);
			if (type === "x") pax = paxRecords(body);
			continue;
		}
		if (type === "L") {
			longName = field(body, 0, body.length);
			continue;
		}
		if (type === "K") {
			longLink = field(body, 0, body.length);
			continue;
		}
		// Only ustar has a prefix there.
		const prefix =
			field(header, 257, 5) === "ustar" ? field(header, 345, 155) : "";
		const short = field(header, 0, PATH_BYTES);
		yield {
			name:
				pax["path"] ??
				longName ??
				(prefix === "" ? short : `${prefix}/${short}`),
			link: pax["linkpath"] ?? longLink ?? field(header, 157, PATH_BYTES),
			type,
			executable: runs(octal(header, 100, 8)),
			body,
		};
		pax = {};
		longName = undefined;
		longLink = undefined;
	}
	return offset;
}

/** Where `tar`'s entries end, and what is appended to it goes. */
export function tarEnd(tar: Uint8Array): number {
	const records = tarRecords(tar);
	let next = records.next();
	while (next.done !== true) next = records.next();
	return next.value;
}

/** What closes an archive. */
export const TAR_END = new Uint8Array(BLOCK * 2);

/** How many bytes a header has for a name, and for a link's target. */
const PATH_BYTES = 100;

/** Whether a header has room for `path` and the NUL that ends it: a longer one is a pax record. */
export const fitsHeader = (path: string): boolean =>
	Buffer.byteLength(path) < PATH_BYTES;

/** An entry's header: owner 0, time 0, so one tree is always the same bytes. */
export function tarHeader(
	name: string,
	type: string,
	size: number,
	mode: number,
	link = "",
): Uint8Array {
	const block = new Uint8Array(BLOCK);
	const put = (text: string, start: number, length: number): void => {
		const bytes = new TextEncoder().encode(text);
		if (bytes.length > length)
			throw new Error(`"${text}" is too long for a tar header`);
		block.set(bytes, start);
	};
	const number = (value: number, start: number, length: number): void => {
		put(`${value.toString(8).padStart(length - 1, "0")}\0`, start, length);
	};
	put(name, 0, PATH_BYTES);
	number(mode, 100, 8);
	number(0, 108, 8);
	number(0, 116, 8);
	number(size, 124, 12);
	number(0, 136, 12);
	put("        ", 148, 8);
	put(type, 156, 1);
	put(link, 157, PATH_BYTES);
	put("ustar\x0000", 257, 8);
	let sum = 0;
	for (const byte of block) sum += byte;
	put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
	return block;
}

/** An entry's bytes, filled up to whole blocks. */
export function padded(bytes: Uint8Array): Uint8Array[] {
	const rest = bytes.length % BLOCK;
	return rest === 0 ? [bytes] : [bytes, new Uint8Array(BLOCK - rest)];
}

/** Whether a file of this mode is one that runs, for anyone. */
export const runs = (mode: number): boolean => (mode & 0o111) !== 0;

/** The mode of a file out of an archive, or in one: of what it had, only whether it runs is kept. */
export function fileMode(executable: boolean): number {
	return executable ? 0o755 : 0o644;
}

/** One regular file, as an archive holds it. */
export function tarFile(
	name: string,
	bytes: Uint8Array,
	executable: boolean,
): Uint8Array[] {
	return [
		tarHeader(name, "0", bytes.length, fileMode(executable)),
		...padded(bytes),
	];
}
