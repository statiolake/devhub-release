/**
 * This Mac's clipboard, read and written by main: the browser's own is
 * refused to a document that has no focus, and a terminal's copy (OSC 52)
 * arrives from tmux at a moment nobody chose.
 */

import { call, family, nothing } from "./calls.js";
import { bytes, record, type Taken, takes, text } from "./takes.js";

const richClipboard = record({ text, html: text });
/** Text and its HTML rendering, for `writeClipboardRich`. */
export type RichClipboard = Taken<typeof richClipboard>;

/**
 * What a page copies: there already, or still being made (a picture drawn, a
 * file asked for). Every copy is asked for at its press either way: a phone's
 * browser writes its clipboard only for a write that begins in one. Main is
 * told once it is made (`preload/shell.ts`).
 */
export type CopyMaking<T> = T | Promise<T>;

export const CLIPBOARD_CALLS = family("clipboard", {
	/** Its text: the Editor's and the command line's `"+`. */
	readClipboard: call<() => string>({ heard: nothing }),
	writeClipboard: call<(text: string) => void>({
		heard: takes(["text", text]),
	}),
	/**
	 * A picture, a diagram of a GUI Agent's answer rasterised by the page
	 * (`shell/conversation/diagramCopy.ts`): PNG bytes; main refuses anything
	 * that is not one.
	 */
	writeClipboardImage: call<
		(png: CopyMaking<Uint8Array>) => void,
		[png: Uint8Array]
	>({ heard: takes(["png", bytes]) }),
	/**
	 * Text with an HTML rendering of it beside: a Markdown preview's copy,
	 * which pastes as its source into an editor and formatted into a document.
	 */
	writeClipboardRich: call<
		(content: CopyMaking<RichClipboard>) => void,
		[content: RichClipboard]
	>({ heard: takes(["content", richClipboard]) }),
});
