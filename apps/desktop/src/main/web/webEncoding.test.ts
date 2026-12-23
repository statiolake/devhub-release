import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { answerEncoding, encodingOf, sendCompressed } from "./webEncoding.js";

const LONG = JSON.stringify({ value: "同じことば ".repeat(2_000) });

describe("what a browser takes", () => {
	it("is the first offered that it names and does not refuse", () => {
		const both = ["br", "gzip"] as const;
		expect(encodingOf("gzip, deflate, br, zstd", both)).toBe("br");
		expect(encodingOf("gzip, deflate", both)).toBe("gzip");
		expect(encodingOf("br;q=0, GZIP;q=0.5", both)).toBe("gzip");
		expect(encodingOf("gzip;q=0.0", both)).toBeUndefined();
		expect(encodingOf("br", ["gzip"])).toBeUndefined();
		expect(encodingOf(undefined, both)).toBeUndefined();
	});
});

describe("an answer", () => {
	it("is compressed when that saves a packet", () => {
		expect(answerEncoding("gzip", LONG)).toBe("gzip");
		expect(answerEncoding("gzip", '{"value":null}')).toBeUndefined();
		expect(answerEncoding(undefined, LONG)).toBeUndefined();
	});

	it("is the same once it is read, and shorter on its way", async () => {
		for (const [encoding, read] of [
			["br", brotliDecompressSync],
			["gzip", gunzipSync],
		] as const) {
			const to = new PassThrough();
			const [sent] = await Promise.all([
				buffer(to),
				sendCompressed(encoding, LONG, to),
			]);
			expect(sent.length).toBeLessThan(LONG.length / 10);
			expect(read(sent).toString()).toBe(LONG);
		}
	});

	it("is over when the phone goes away under it", async () => {
		const to = new PassThrough();
		const sent = sendCompressed("gzip", LONG, to);
		to.destroy();
		await expect(sent).resolves.toBeUndefined();
	});
});
