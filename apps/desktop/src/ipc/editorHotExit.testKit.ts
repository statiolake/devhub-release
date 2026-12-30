import type { EditorHotExitBufferWire } from "./editorHotExit.js";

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
