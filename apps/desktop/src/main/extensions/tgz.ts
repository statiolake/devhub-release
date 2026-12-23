/**
 * Unpacking `devhub-extension.tgz` here, in Node: no `tar` is run on this
 * Mac (`docs/bundled-binaries.md`). Only what an extension ships is
 * accepted: regular files and directories, under the archive's root, with
 * no `..`, no absolute path, no link and no device. Anything else refuses
 * the whole archive, and nothing is left behind.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { safePath, tarRecords } from "../tar.js";

/** An extension is bundled files; this is far past any real one. */
const MAX_UNPACKED = 256 * 1024 * 1024;

export interface TarFile {
	/** Relative, `/`-separated, normalised. */
	readonly path: string;
	readonly bytes: Uint8Array;
	readonly executable: boolean;
}

/** Every regular file of a gzipped tar, validated. */
export function readTgz(tgz: Uint8Array): readonly TarFile[] {
	const tar = gunzipSync(tgz, { maxOutputLength: MAX_UNPACKED });
	const files: TarFile[] = [];
	const seen = new Set<string>();
	for (const { name, type, executable, body } of tarRecords(
		tar,
		"pax headers are not accepted; pack with plain ustar or GNU names",
	)) {
		const path = safePath(name);
		// Files make their directories.
		if (type === "5") continue;
		if (type !== "0" && type !== "\0") {
			throw new Error(
				`"${name}" is a ${type === "1" || type === "2" ? "link" : `type ${type} entry`}; ` +
					"an extension ships files and directories only",
			);
		}
		if (path === "" || path === ".") throw new Error(`"${name}" names no file`);
		if (seen.has(path)) throw new Error(`"${path}" is in the archive twice`);
		seen.add(path);
		files.push({
			path,
			bytes: new Uint8Array(body),
			executable,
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
