/**
 * The bytes of a picture from the web that a page shows, for a copy or a file
 * of it: a page draws a picture of another origin and may not read it.
 */

import type { EmbedFileWire } from "./embeds.js";
import { call, family, reads } from "./calls.js";
import { takes, text } from "./takes.js";

/** A picture's bytes and what they are. */
export type PictureBytes = Pick<EmbedFileWire, "mediaType" | "bytes">;

export const WEB_PICTURE_CALLS = family("webPicture", {
	/**
	 * The picture at an https address, asked for by the person's Copy or Save;
	 * rejects with why it could not be read.
	 */
	readWebPicture: reads(
		call<(url: string) => PictureBytes>({ heard: takes(["url", text]) }),
	),
});
