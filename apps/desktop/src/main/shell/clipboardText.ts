/**
 * This Mac's clipboard as text, for the programs that read and write it
 * through DevHub (`docs/clipboard.md`): the `devhub clipboard` command, and a
 * copy in a terminal.
 */

import { electron } from "../electron.js";
import { MAX_CLIPBOARD_BYTES, MAX_CLIPBOARD_SAID } from "../cli/protocol.js";
import { Refusal } from "../../model/refusal.js";

/** The text there, never more than the socket carries (`MAX_CLIPBOARD_BYTES`). */
export async function clipboardText(): Promise<string> {
	const text = await electron.clipboard.readText();
	if (Buffer.byteLength(text, "utf8") > MAX_CLIPBOARD_BYTES) {
		throw new Refusal(
			`このマシンのクリップボードが ${MAX_CLIPBOARD_SAID} を超えているので、貼り付けていません`,
		);
	}
	return text;
}

/**
 * Put text a program copied there. Text that is there already is left as it
 * is, with whatever else the clipboard holds beside it (its HTML, a
 * picture): a paste that went round through a tmux buffer
 * (`refresh-client -l`, `docs/clipboard.md`) comes back as the same text.
 */
export async function putClipboardText(text: string): Promise<void> {
	if ((await electron.clipboard.readText()) === text) return;
	await electron.clipboard.writeText(text);
}
