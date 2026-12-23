/**
 * The link framing: several ports over one stdin and one stdout.
 *
 * A program DevHub starts with `spawnStream` on another machine (an
 * extension host over `ssh` or `docker exec`) has one stdin and one stdout,
 * and DevHub talks to it on several ports at once (`extensions.md`,
 * "The port mesh"). Each message of each port is one frame:
 *
 *     0-3  the body's length in bytes, big endian
 *     4-   the body, UTF-8 JSON: {"port": n, "message": …} or {"port": n, "end": true}
 *
 * `end` says that port is over on the side that sent it.
 *
 * This is the third framing in DevHub, and on purpose not one of the other
 * two: `frame.ts` is a page channel's envelope (versioned, little endian,
 * raw bytes after the metadata) and the hub's (`terminal/hubChild.ts`) is
 * DevHub's own CLI's. This one is spoken by a program of ours on the far side
 * that is plain Node, with nothing but this file to share, so it is the
 * simplest that carries JSON: no version byte (both ends are one build, the
 * host delivered by digest), and every message a JSON value. A message that
 * JSON cannot carry exactly — `undefined`, bytes, a `Map` — is not a
 * message here; ports on a link carry JSON-RPC.
 *
 * Pure, and free of `node:` imports: the extension host imports it under its
 * purity rule.
 */

import { isRecord } from "../model/record.js";
import { failureText } from "../model/failure.js";

/** The largest body either side accepts: a frame over it is a fault. */
export const LINK_FRAME_MAX_BYTES = 64 * 1024 * 1024;

const HEADER_BYTES = 4;

/** One frame: a message on a port, or that port's end. */
export type LinkFrame =
	| { readonly port: number; readonly message: unknown }
	| { readonly port: number; readonly end: true };

/** A frame that breaks the rules above: the link is over, as a fault. */
export class LinkFrameError extends Error {
	override readonly name = "LinkFrameError";
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function validPort(port: unknown): port is number {
	return (
		typeof port === "number" &&
		Number.isSafeInteger(port) &&
		port >= 0 &&
		port <= 0xffff_ffff
	);
}

/** One frame as bytes. Throws for a frame that cannot be one. */
export function encodeLinkFrame(frame: LinkFrame): Uint8Array {
	if (!validPort(frame.port)) {
		throw new LinkFrameError(
			`a link port is a whole number, not ${String(frame.port)}`,
		);
	}
	if ("message" in frame && frame.message === undefined) {
		throw new LinkFrameError(
			`a message on link port ${String(frame.port)} was undefined, which JSON cannot carry`,
		);
	}
	const body = encoder.encode(
		JSON.stringify(
			"end" in frame
				? { port: frame.port, end: true }
				: { port: frame.port, message: frame.message },
		),
	);
	if (body.byteLength > LINK_FRAME_MAX_BYTES) {
		throw new LinkFrameError(
			`a message on link port ${String(frame.port)} is ${String(body.byteLength)} bytes, over the ${String(LINK_FRAME_MAX_BYTES)} a frame may be`,
		);
	}
	const bytes = new Uint8Array(HEADER_BYTES + body.byteLength);
	new DataView(bytes.buffer).setUint32(0, body.byteLength, false);
	bytes.set(body, HEADER_BYTES);
	return bytes;
}

function decodeBody(body: Uint8Array): LinkFrame {
	let text: string;
	let value: unknown;
	try {
		text = decoder.decode(body);
		value = JSON.parse(text);
	} catch (error: unknown) {
		throw new LinkFrameError(
			`a link frame's body is not UTF-8 JSON: ${failureText(error)}`,
		);
	}
	if (!isRecord(value)) {
		throw new LinkFrameError("a link frame's body is not a JSON object");
	}
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort().join(",");
	if (!validPort(record["port"])) {
		throw new LinkFrameError(
			`a link frame's port is not a whole number: ${JSON.stringify(record["port"])}`,
		);
	}
	const port = record["port"];
	if (keys === "message,port") return { port, message: record["message"] };
	if (keys === "end,port" && record["end"] === true) return { port, end: true };
	throw new LinkFrameError(
		`a link frame on port ${String(port)} has neither one message nor an end (keys: ${keys})`,
	);
}

/**
 * Frames out of bytes that arrive in pieces of any size, split anywhere.
 *
 * `push` throws `LinkFrameError` at the first frame that breaks the rules,
 * and the reader is no use after: what follows a bad frame cannot be found.
 */
export class LinkFrameReader {
	#pending: Uint8Array = new Uint8Array(0);
	#broken = false;

	push(chunk: Uint8Array): LinkFrame[] {
		if (this.#broken) {
			throw new LinkFrameError("the link's frames were already broken");
		}
		this.#pending =
			this.#pending.byteLength === 0 ? chunk : concat(this.#pending, chunk);
		const frames: LinkFrame[] = [];
		try {
			for (;;) {
				if (this.#pending.byteLength < HEADER_BYTES) break;
				const size = new DataView(
					this.#pending.buffer,
					this.#pending.byteOffset,
					HEADER_BYTES,
				).getUint32(0, false);
				if (size > LINK_FRAME_MAX_BYTES) {
					throw new LinkFrameError(
						`a link frame says it is ${String(size)} bytes, over the ${String(LINK_FRAME_MAX_BYTES)} a frame may be`,
					);
				}
				if (this.#pending.byteLength < HEADER_BYTES + size) break;
				frames.push(
					decodeBody(this.#pending.subarray(HEADER_BYTES, HEADER_BYTES + size)),
				);
				this.#pending = this.#pending.subarray(HEADER_BYTES + size);
			}
		} catch (error: unknown) {
			this.#broken = true;
			throw error;
		}
		return frames;
	}

	/** Bytes of a frame not yet whole: at the stream's end, a cut-off frame. */
	get pendingBytes(): number {
		return this.#pending.byteLength;
	}
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	const joined = new Uint8Array(a.byteLength + b.byteLength);
	joined.set(a, 0);
	joined.set(b, a.byteLength);
	return joined;
}
