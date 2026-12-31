import type { IncomingMessage } from "node:http";
import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { fakeOf } from "../../model/fake.testKit.js";
import {
	acceptKey,
	acceptWebSocket,
	decodeFrame,
	encodeFrame,
} from "./websocket.js";

/** `written`: what the other end is sent. */
function accepted() {
	const written: Buffer[] = [];
	const socket = new Duplex({
		read: () => undefined,
		write: (chunk: Buffer, _encoding, done) => {
			written.push(chunk);
			done();
		},
	});
	const connection = acceptWebSocket(
		fakeOf<IncomingMessage>("IncomingMessage", {
			headers: { "sec-websocket-key": "k", upgrade: "websocket" },
		}),
		socket,
		Buffer.alloc(0),
	)!;
	return { connection, socket, written };
}

describe("the WebSocket the CDP endpoint speaks", () => {
	it("answers the handshake as RFC 6455 says", () => {
		expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe(
			"s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
		);
	});

	it("reads a masked client frame of any length, and waits for the rest of one", () => {
		for (const length of [5, 300, 70_000]) {
			const payload = Buffer.from("x".repeat(length));
			const mask = Buffer.from([1, 2, 3, 4]);
			const masked = Buffer.from(
				payload.map((byte, index) => byte ^ mask[index % 4]!),
			);
			const header =
				length < 126
					? Buffer.from([0x81, 0x80 | length])
					: length < 65_536
						? Buffer.concat([
								Buffer.from([0x81, 0x80 | 126]),
								Buffer.from([length >> 8, length & 255]),
							])
						: (() => {
								const big = Buffer.alloc(10);
								big[0] = 0x81;
								big[1] = 0x80 | 127;
								big.writeBigUInt64BE(BigInt(length), 2);
								return big;
							})();
			const frame = Buffer.concat([header, mask, masked]);
			expect(decodeFrame(frame.subarray(0, frame.length - 1))).toEqual({
				kind: "partial",
			});
			const decoded = decodeFrame(frame);
			expect(decoded).toMatchObject({
				kind: "frame",
				frame: { fin: true, opcode: 1, size: frame.length },
			});
			expect(decoded.kind === "frame" && decoded.frame.payload).toEqual(
				payload,
			);
		}
	});

	it("refuses a frame by the length it says, before its bytes come", () => {
		const header = Buffer.alloc(10);
		header[0] = 0x81;
		header[1] = 0x80 | 127;
		header.writeBigUInt64BE(64n * 1024n * 1024n + 1n, 2);
		expect(decodeFrame(header)).toEqual({ kind: "too-big" });
	});

	it("writes server frames unmasked, with the length in the form it needs", () => {
		expect(encodeFrame(1, Buffer.from("hi"))).toEqual(
			Buffer.from([0x81, 2, 104, 105]),
		);
		expect(encodeFrame(1, Buffer.alloc(300)).subarray(0, 4)).toEqual(
			Buffer.from([0x81, 126, 1, 44]),
		);
		expect(encodeFrame(1, Buffer.alloc(70_000))[1]).toBe(127);
	});

	it("takes a message in many frames, and refuses one larger together than a frame may be", () => {
		const { connection, socket, written } = accepted();
		const said: string[] = [];
		let closed = false;
		connection.onMessage((text) => said.push(text));
		connection.onClose(() => {
			closed = true;
		});
		/** Not the message's last: its first (text) or one after. */
		const part = (opcode: 0 | 1, payload: Buffer) => {
			const frame = encodeFrame(opcode, payload);
			frame[0] = opcode;
			return frame;
		};
		socket.emit("data", part(1, Buffer.from("a")));
		socket.emit("data", encodeFrame(0, Buffer.from("b")));
		expect(said).toEqual(["ab"]);
		const half = Buffer.alloc(33 * 1024 * 1024);
		socket.emit("data", part(1, half));
		expect(closed).toBe(false);
		socket.emit("data", part(0, half));
		expect(closed).toBe(true);
		expect(said).toEqual(["ab"]);
		expect(written.at(-1)!.readUInt16BE(2)).toBe(1009);
	});

	it("hears nothing more once closed, not even what came with the message that closed it", () => {
		const { connection, socket, written } = accepted();
		const said: string[] = [];
		connection.onMessage((text) => {
			said.push(text);
			connection.close(1008, "no longer allowed");
		});
		const text = (words: string) => encodeFrame(1, Buffer.from(words));
		socket.emit("data", Buffer.concat([text("one"), text("two")]));
		const until = written.length;
		socket.emit("data", text("three"));
		socket.emit("data", encodeFrame(9, Buffer.from("ping")));
		expect(said).toEqual(["one"]);
		expect(written).toHaveLength(until);
	});
});
