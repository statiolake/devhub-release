/** What the tests of the Editor's files share. */

import { Buffer } from "node:buffer";
import type { EditorFileReadWire } from "../../ipc/editorFiles.js";
import { versionOf } from "../runtime/wholeFile.js";
import {
	EditorFiles,
	type EditorFilesOptions,
	type FilesRuntime,
	type FileWriteRequest,
} from "./files.js";

/** The hash of a file holding `text` as UTF-8. */
export const hashText = (text: string): string =>
	versionOf(Buffer.from(text, "utf8"));

/** On another machine, polled by nothing but a test's own look. */
export const filesOn = (
	runtime: FilesRuntime,
	options: Partial<EditorFilesOptions> = {},
): EditorFiles =>
	new EditorFiles(() => Promise.resolve(runtime), {
		local: false,
		pollMs: 60_000,
		onChange: () => undefined,
		...options,
	});

type ReadText = Extract<EditorFileReadWire, { readonly kind: "text" }>;

/** What a read of a UTF-8 file holding `text` answers. */
export const utf8Read = (text: string): ReadText => ({
	kind: "text",
	text,
	encoding: "utf-8",
	bom: false,
	hash: hashText(text),
});

export async function readText(
	files: EditorFiles,
	path: string,
): Promise<ReadText> {
	const read = await files.read(path);
	if (read.kind !== "text") throw new Error("not read");
	return read;
}

/** A `:w` in UTF-8. */
export const aWrite = (
	path: string,
	text: string,
	hash: string | null,
	more: Partial<FileWriteRequest> = {},
): FileWriteRequest => ({
	path,
	text,
	encoding: "utf-8",
	bom: false,
	hash,
	force: false,
	...more,
});
