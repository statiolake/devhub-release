/**
 * Unpacking `devhub-extension.tgz` here, in Node: no `tar` is run on this
 * Mac (`docs/bundled-binaries.md`). Only what an extension ships is
 * accepted: regular files and directories, under the archive's root, with
 * no `..`, no absolute path, no link and no device. Anything else refuses
 * the whole archive, and nothing is left behind.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { gunzipSync } from "node:zlib";

const BLOCK = 512;
/** An extension is bundled files; this is far past any real one. */
const MAX_UNPACKED = 256 * 1024 * 1024;

export interface TarFile {
	/** Relative, `/`-separated, normalised. */
	readonly path: string;
	readonly bytes: Uint8Array;
	readonly executable: boolean;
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

/** The safe, normalised relative path of an entry, or the reason it is refused. */
export function safeEntryPath(name: string): string {
	if (name.includes("\0") || name.includes("\\")) {
		throw new Error(`"${name}" is not a path an extension may ship`);
	}
	if (name.startsWith("/")) throw new Error(`"${name}" is an absolute path`);
	const normal = posix
		.normalize(name)
		.replace(/^\.\//u, "")
		.replace(/\/$/u, "");
	if (
		normal === ".." ||
		normal.startsWith("../") ||
		normal.split("/").includes("..")
	) {
		throw new Error(`"${name}" leaves the extension's directory`);
	}
	return normal;
}

/** Every regular file of a gzipped tar, validated. */
export function readTgz(tgz: Uint8Array): readonly TarFile[] {
	const tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED });
	const files: TarFile[] = [];
	const seen = new Set<string>();
	let offset = 0;
	let longName: string | undefined;
	while (offset + BLOCK <= tar.length) {
		const header = tar.subarray(offset, offset + BLOCK);
		if (header.every((byte) => byte === 0)) break;
		const size = octal(header, 124, 12);
		const type = String.fromCharCode(header[156] ?? 0);
		const mode = octal(header, 100, 8);
		const prefix = field(header, 345, 155);
		let name = field(header, 0, 100);
		if (prefix !== "" && field(header, 257, 5) === "ustar") {
			name = `${prefix}/${name}`;
		}
		const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
		if (body.length !== size) throw new Error("the archive is cut off");
		offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
		if (type === "L") {
			// GNU long name: applies to the next entry.
			longName = new TextDecoder().decode(body).replace(/\0.*$/su, "");
			continue;
		}
		if (type === "x" || type === "g") {
			throw new Error(
				"pax headers are not accepted; pack with plain ustar or GNU names",
			);
		}
		const entryName = longName ?? name;
		longName = undefined;
		if (type === "5") {
			// Checked, then nothing to do: files make their directories.
			safeEntryPath(entryName);
			continue;
		}
		if (type !== "0" && type !== "\0") {
			throw new Error(
				`"${entryName}" is a ${type === "1" || type === "2" ? "link" : `type ${type} entry`}; ` +
					"an extension ships files and directories only",
			);
		}
		const path = safeEntryPath(entryName);
		if (path === "" || path === ".")
			throw new Error(`"${entryName}" names no file`);
		if (seen.has(path)) throw new Error(`"${path}" is in the archive twice`);
		seen.add(path);
		files.push({
			path,
			bytes: new Uint8Array(body),
			executable: (mode & 0o111) !== 0,
		});
	}
	return files;
}

/**
 * Write `files` under `directory`. A file whose parent is another file, or
 * that leaves `directory`, is refused before anything is written.
 */
export function writeFiles(directory: string, files: readonly TarFile[]): void {
	const paths = new Set(files.map((file) => file.path));
	for (const file of files) {
		const parts = file.path.split("/");
		for (let i = 1; i < parts.length; i += 1) {
			if (paths.has(parts.slice(0, i).join("/"))) {
				throw new Error(
					`"${file.path}" is inside the file "${parts.slice(0, i).join("/")}"`,
				);
			}
		}
	}
	for (const file of files) {
		const target = join(directory, ...file.path.split("/"));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, file.bytes, {
			mode: file.executable ? 0o755 : 0o644,
		});
	}
}
