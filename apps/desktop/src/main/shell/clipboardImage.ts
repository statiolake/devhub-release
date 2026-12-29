/**
 * A picture put on the clipboard: a diagram from a GUI Agent's answer,
 * which the page has already rasterised to a PNG
 * (`shell/conversation/diagramCopy.ts`).
 *
 * Main writes it for the reason it writes text (`writeClipboard`): the page's
 * own clipboard is gated on its document having the focus, and the Agents
 * view does not always have it at the moment of a click. What arrives is
 * checked before it reaches the pasteboard — bytes, a PNG's signature, a
 * bounded size, and an image `nativeImage` can decode — because a page is
 * not trusted to have sent what it says it sent.
 */

import { megabytes } from "../../model/amounts.js";
import { pictureKindOf } from "../../model/pictures.js";
import { bufferOf } from "../../model/bytes.js";
import { electron } from "../electron.js";
import { Refusal } from "../../model/refusal.js";

/** Far beyond any diagram at 2x; past it the page has sent something else. */
export const MAX_CLIPBOARD_PNG_BYTES = 64 * 1024 * 1024;

/** `value` as PNG bytes, or a thrown reason it is not one. */
export function clipboardPng(value: Uint8Array): Buffer {
	if (value.byteLength > MAX_CLIPBOARD_PNG_BYTES) {
		throw new Refusal(
			`The image to copy is too large (over ${megabytes(MAX_CLIPBOARD_PNG_BYTES)}).`,
			`画像が ${megabytes(MAX_CLIPBOARD_PNG_BYTES)} を超えているため、コピーできません。`,
		);
	}
	if (pictureKindOf(value)?.mediaType !== "image/png") {
		throw new Error("The image to copy is not a PNG.");
	}
	return bufferOf(value);
}

/** Write the PNG `value` to the clipboard as an image, or reject why not. */
export async function writeClipboardImage(value: Uint8Array): Promise<void> {
	const png = clipboardPng(value);
	if (electron.nativeImage.createFromBuffer(png).isEmpty()) {
		throw new Refusal(
			"The image to copy could not be read.",
			"コピーする画像を読めませんでした。",
		);
	}
	await electron.clipboard.write([
		new electron.ClipboardItem({
			"image/png": new Blob([Uint8Array.from(png)], { type: "image/png" }),
		}),
	]);
}
