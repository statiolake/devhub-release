/**
 * The page and its files over a phone's network: each is compressed once and
 * kept, and an open after the first transfers what changed.
 *
 * Only what is the same for whoever asks comes through here. The page and
 * its files hold no data of the person's and nothing of the request, so they
 * may be kept by a browser; what `/api/` answers is not (`webServer.ts`).
 */

import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import { encodingOf } from "./webEncoding.js";

const gzip = promisify(gzipCallback);

/** One answer for the page or a file, for the caller's own headers to join. */
export interface FileAnswer {
	/** 304: the browser has these bytes already. */
	readonly status: 200 | 304;
	readonly headers: Readonly<Record<string, string>>;
	readonly body?: Buffer;
}

export interface WebFileRequest {
	readonly acceptEncoding: string | undefined;
	readonly ifNoneMatch: string | undefined;
}

/**
 * A file the build named by its content (Vite's `[name]-[hash].ext`): under
 * its name it never changes, so a browser that has it never asks again.
 */
const NAMED_BY_CONTENT = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;

/** Compressed by what they are; a second pass costs time and saves nothing. */
const PACKED = /\.(png|webp|woff2?)$/;

function holds(ifNoneMatch: string | undefined, etag: string): boolean {
	return (ifNoneMatch ?? "")
		.split(",")
		.some((each) => each.trim().replace(/^W\//, "") === etag);
}

export class WebFiles {
	/** By name, the bytes last served under it: their digest, and compressed. */
	readonly #kept = new Map<
		string,
		{ readonly digest: string; readonly zipped: Promise<Buffer | undefined> }
	>();

	/** The answer for `name`, which is `bytes` now. */
	async answer(
		name: string,
		bytes: Buffer,
		request: WebFileRequest,
	): Promise<FileAnswer> {
		const digest = createHash("sha256").update(bytes).digest("base64url");
		let kept = this.#kept.get(name);
		if (kept?.digest !== digest) {
			kept = { digest, zipped: compressed(name, bytes) };
			this.#kept.set(name, kept);
		}
		// The one encoding offered: a browser asks for a better one only over
		// https, and the page is as often served without it, on the tailnet's
		// own encryption.
		const zipped =
			encodingOf(request.acceptEncoding, ["gzip"]) === undefined
				? undefined
				: await kept.zipped;
		// Two encodings of one file are two answers, and a browser that holds
		// one is not told it holds the other.
		const etag = `"${digest}${zipped === undefined ? "" : "-gzip"}"`;
		const headers = {
			etag,
			vary: "accept-encoding",
			"cache-control": NAMED_BY_CONTENT.test(name)
				? "private, max-age=31536000, immutable"
				: // Kept, and asked about each time: the page names the files of
					// the build DevHub runs now, and wears the theme it has now.
					"private, no-cache",
		};
		if (holds(request.ifNoneMatch, etag)) return { status: 304, headers };
		const body = zipped ?? bytes;
		return {
			status: 200,
			headers: {
				...headers,
				"content-length": String(body.length),
				...(zipped === undefined ? {} : { "content-encoding": "gzip" }),
			},
			body,
		};
	}
}

/** `bytes` compressed, off the main thread; `undefined`: it would save nothing. */
async function compressed(
	name: string,
	bytes: Buffer,
): Promise<Buffer | undefined> {
	if (PACKED.test(name)) return undefined;
	const zipped = await gzip(bytes, { level: 9 });
	return zipped.length < bytes.length ? zipped : undefined;
}
