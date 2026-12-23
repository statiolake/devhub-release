/**
 * The entries of a tar, as it says them: what DevHub unpacks here is read in
 * Node, and no `tar` is run (`docs/bundled-binaries.md`). Which kinds of entry
 * are taken is its caller's (`extensions/tgz.ts`,
 * `languageServers/archive.ts`).
 */

import { posix } from "node:path";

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
	if (normal.split("/").includes(".."))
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
		if (!Number.isInteger(length) || length <= 0) break;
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

/**
 * Every entry of `tar`, in order, long names (GNU's, pax's) put on the entry
 * they are of. A pax header is refused with `noPax`, its sentence, where one
 * is given.
 */
export function* tarRecords(
	tar: Uint8Array,
	noPax?: string,
): Generator<TarRecord> {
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
		const short = field(header, 0, 100);
		yield {
			name:
				pax["path"] ??
				longName ??
				(prefix === "" ? short : `${prefix}/${short}`),
			link: pax["linkpath"] ?? longLink ?? field(header, 157, 100),
			type,
			executable: (octal(header, 100, 8) & 0o111) !== 0,
			body,
		};
		pax = {};
		longName = undefined;
		longLink = undefined;
	}
}
