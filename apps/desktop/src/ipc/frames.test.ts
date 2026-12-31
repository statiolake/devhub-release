import { describe, expect, it } from "vitest";

import { joinBytes } from "../model/joinBytes.js";
import {
	encodeLinkFrame,
	LINK_FRAME_MAX_BYTES,
	LinkFrameError,
	LinkFrameReader,
	type LinkFrame,
} from "./frames.js";

const FRAMES: readonly LinkFrame[] = [
	{
		kind: "message",
		port: 0,
		message: { jsonrpc: "2.0", id: 1, method: "initialize" },
	},
	{ kind: "message", port: 7, message: "héllo — 世界" },
	{ kind: "end", port: 7 },
	{ kind: "message", port: 4_294_967_295, message: null },
	{ kind: "message", port: 2, message: [1, 2.5, false] },
];

const joined = (frames: readonly LinkFrame[]): Uint8Array =>
	joinBytes(frames.map(encodeLinkFrame));

function header(size: number): Uint8Array {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, size, false);
	return bytes;
}

function framed(body: string): Uint8Array {
	const text = new TextEncoder().encode(body);
	const bytes = new Uint8Array(4 + text.byteLength);
	bytes.set(header(text.byteLength), 0);
	bytes.set(text, 4);
	return bytes;
}

describe("link frames", () => {
	it("are a big-endian length, then the JSON", () => {
		const bytes = encodeLinkFrame({ kind: "message", port: 3, message: "a" });
		const body = '{"kind":"message","port":3,"message":"a"}';
		expect([...bytes.subarray(0, 4)]).toEqual([0, 0, 0, body.length]);
		expect(new TextDecoder().decode(bytes.subarray(4))).toBe(body);
		expect(
			new TextDecoder().decode(
				encodeLinkFrame({ kind: "end", port: 3 }).subarray(4),
			),
		).toBe('{"kind":"end","port":3}');
	});

	it("are read back whole when the bytes are split at every boundary", () => {
		const bytes = joined(FRAMES);
		for (let cut = 0; cut <= bytes.byteLength; cut++) {
			const reader = new LinkFrameReader();
			const read = [
				...reader.push(bytes.subarray(0, cut)),
				...reader.push(bytes.subarray(cut)),
			];
			expect(read).toEqual(FRAMES);
			expect(reader.pendingBytes).toBe(0);
		}
	});

	it("are read back whole a byte at a time, and joined many to a chunk", () => {
		const bytes = joined(FRAMES);
		const reader = new LinkFrameReader();
		const read: LinkFrame[] = [];
		for (let at = 0; at < bytes.byteLength; at++)
			read.push(...reader.push(bytes.subarray(at, at + 1)));
		expect(read).toEqual(FRAMES);
		expect(new LinkFrameReader().push(bytes)).toEqual(FRAMES);
	});

	it("count a frame not yet whole as pending", () => {
		const reader = new LinkFrameReader();
		const bytes = encodeLinkFrame({ kind: "message", port: 1, message: "x" });
		expect(reader.push(bytes.subarray(0, 6))).toEqual([]);
		expect(reader.pendingBytes).toBe(6);
	});

	it("refuse what JSON cannot carry, and a port that is not a whole number", () => {
		expect(() =>
			encodeLinkFrame({ kind: "message", port: 1, message: undefined }),
		).toThrow(LinkFrameError);
		expect(() =>
			encodeLinkFrame({ kind: "message", port: -1, message: 1 }),
		).toThrow(LinkFrameError);
		expect(() =>
			encodeLinkFrame({ kind: "message", port: 1.5, message: 1 }),
		).toThrow(LinkFrameError);
	});

	it.each([
		["not JSON", "{port"],
		["not an object", "[1]"],
		["a port that is no number", '{"kind":"message","port":"1","message":1}'],
		["a negative port", '{"kind":"message","port":-1,"message":1}'],
		["no kind", '{"port":1,"message":1}'],
		["a message without one", '{"kind":"message","port":1}'],
		["an end with a message", '{"kind":"end","port":1,"message":1}'],
		["a kind there is not", '{"kind":"over","port":1}'],
		["a key of its own", '{"kind":"message","port":1,"message":1,"extra":2}'],
	])("refuse a body that is %s", (_name, body) => {
		expect(() => new LinkFrameReader().push(framed(body))).toThrow(
			LinkFrameError,
		);
	});

	it("refuse a body that is not UTF-8", () => {
		const bytes = new Uint8Array([0, 0, 0, 2, 0xc3, 0x28]);
		expect(() => new LinkFrameReader().push(bytes)).toThrow(LinkFrameError);
	});

	it("refuse a length over the bound before waiting for its bytes", () => {
		const reader = new LinkFrameReader();
		expect(() => reader.push(header(LINK_FRAME_MAX_BYTES + 1))).toThrow(
			LinkFrameError,
		);
		// And nothing after a broken frame is read as a frame.
		expect(() =>
			reader.push(encodeLinkFrame({ kind: "message", port: 1, message: 1 })),
		).toThrow(LinkFrameError);
	});
});
