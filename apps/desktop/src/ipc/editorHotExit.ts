/**
 * A modified buffer as hot exit keeps it (`main/editorHost/hotExit.ts`): as
 * an Editor sends it, as main writes it and as an Editor starts from it.
 */

import { isTextEncoding, type TextEncoding } from "../model/textEncoding.js";
import type { WrittenKind } from "../model/editorSessionFile.js";
import type { FileRef } from "../model/workspaceFile.js";
import { workspaceFile } from "./editorFiles.js";
import {
	by,
	count,
	flag,
	kinds,
	listOf,
	nullable,
	optional,
	record,
	type Take,
	text,
} from "./takes.js";

/**
 * A modified buffer as hot exit keeps it (`docs/editor.md` "Hot exit"):
 * its text, which buffer it was (its number, a file's path or untitled),
 * the hash of the disk version it was read at and its cursors.
 */
export interface EditorHotExitBufferWire {
	readonly number: number;
	readonly kind: WrittenKind;
	/** A `file`'s, and no untitled one's. */
	readonly file?: FileRef;
	/** Without the BOM; line ends as the buffer has them. */
	readonly text: string;
	/** The hash the buffer was read or last written at; `null`: not on disk then. */
	readonly base: string | null;
	readonly bom: boolean;
	/** The encoding it is written in (`editor.encoding`). */
	readonly encoding: TextEncoding;
	/** The primary cursor's place, a fallback for a buffer the session does not show. */
	readonly cursor: { readonly lineNumber: number; readonly column: number };
}

/**
 * A modified buffer the page sends to be kept (`main/editorHost/hotExit.ts`):
 * what `EditorHotExitBufferWire` says of it, and its text as the chunks of
 * its model's snapshot (`ITextModel.createSnapshot`), not one string.
 */
export type EditorBackupWire = Omit<EditorHotExitBufferWire, "text"> & {
	readonly chunks: readonly string[];
};

const kept = {
	number: count,
	base: nullable(text),
	bom: flag,
	encoding: by(isTextEncoding, "an encoding"),
	cursor: record({ lineNumber: count, column: count }),
};
/** A modified buffer, with `of` it: a file's, or an untitled one, which names none. */
const buffer = <const S extends Readonly<Record<string, Take<unknown>>>>(
	of: S,
) =>
	kinds("kind", {
		file: { ...kept, ...of, file: workspaceFile },
		untitled: {
			...kept,
			...of,
			file: optional(
				by((given): given is undefined => given === undefined, "left out"),
			),
		},
	});

/** What a page sends to be kept: refused with none of its text. */
export const hotExitBackup: Take<EditorBackupWire> = buffer({
	chunks: listOf(text),
});

const keptBuffer: Take<EditorHotExitBufferWire> = buffer({ text });

/**
 * Buffers as hot exit keeps them (a first-format file, a header), checked.
 * A record that is not one is refused as a whole, by its place in the list
 * only: its text is never named.
 */
export function hotExitBuffers(value: unknown): EditorHotExitBufferWire[] {
	if (!Array.isArray(value))
		throw new Error("the Editor's unsaved buffers are not a list");
	return value.map((one: unknown, index) => {
		try {
			return keptBuffer(one, "it");
		} catch (error) {
			throw new Error(
				`the Editor's unsaved buffer ${String(index + 1)} is not one`,
				{ cause: error },
			);
		}
	});
}
