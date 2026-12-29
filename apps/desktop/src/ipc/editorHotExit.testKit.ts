/** A whole one of what `ipc/editorHotExit.ts` declares, for the tests that make them. */

import type { EditorHotExitBufferWire } from "./editorHotExit.js";

/** A whole `EditorHotExitBufferWire`: a test names what its case is about. */
export const anEditorHotExitBufferWire = (
	over: Partial<EditorHotExitBufferWire> = {},
): EditorHotExitBufferWire => ({
	number: 1,
	kind: "file",
	text: "scratch",
	base: null,
	bom: false,
	encoding: "utf-8",
	cursor: { lineNumber: 2, column: 3 },
	...over,
});
