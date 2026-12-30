/**
 * A modified buffer as hot exit keeps it (`docs/editor.md` "Hot exit"): as an
 * Editor sends it, as main writes it (`main/editorHost/hotExit.ts`) and as an
 * Editor starts from it.
 */

import type { Pos } from "../../../../packages/extension-api/devhub.js";
import { type DecodedText } from "../model/textEncoding.js";
import type { WrittenKind } from "../model/editorSessionFile.js";
import type { FileRef } from "../model/workspaceFile.js";
import { workspaceFile, encoding } from "./editorFiles.js";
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

export interface EditorHotExitBufferWire
	extends Omit<DecodedText, "ambiguous"> {
	readonly number: number;
	readonly kind: WrittenKind;
	/** A `file`'s, and no untitled one's. */
	readonly file?: FileRef;
	/** `FileState.base` as it was then. */
	readonly base: string | null;
	/** The primary cursor's place, a fallback for a buffer the session does not show. */
	readonly cursor: Pos;
}

/**
 * As the page sends it: its text as the chunks of its model's snapshot
 * (`ITextModel.createSnapshot`).
 */
export type EditorBackupWire = Omit<EditorHotExitBufferWire, "text"> & {
	readonly chunks: readonly string[];
};

const kept = {
	number: count,
	base: nullable(text),
	bom: flag,
	encoding,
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

/** Refused with none of its text. */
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
