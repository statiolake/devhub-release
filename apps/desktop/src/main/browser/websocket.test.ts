/** The WebSocket the CDP endpoint speaks. */

import { describe, expect, it } from "vitest";
import { acceptKey, decodeFrame, encodeFrame } from "./websocket.js";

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
			expect(decodeFrame(frame.subarray(0, frame.length - 1))).toBeUndefined();
			const decoded = decodeFrame(frame);
			expect(decoded).toMatchObject({
				fin: true,
				opcode: 1,
				size: frame.length,
			});
			expect((decoded as { payload: Buffer }).payload.equals(payload)).toBe(
				true,
			);
		}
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
});
