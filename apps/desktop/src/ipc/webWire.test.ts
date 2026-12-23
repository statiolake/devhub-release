import { describe, expect, it } from "vitest";
import { readStreamFrames, streamFrame } from "./webWire.js";

describe("a frame of the stream", () => {
	const steps = streamFrame("steps", JSON.stringify({ a: "1\n\ndata: 2" }));
	const state = streamFrame("snapshot", "null", "v1");

	it("is a server-sent event's: a data line and an empty one", () => {
		expect(state).toBe(
			'data: {"channel":"snapshot","version":"v1","payload":null}\n\n',
		);
	});

	it("reads back as it was said, wherever what arrives is cut", () => {
		const whole = steps + state;
		for (let cut = 0; cut <= whole.length; cut += 1) {
			const first = readStreamFrames(whole.slice(0, cut));
			const then = readStreamFrames(first.rest + whole.slice(cut));
			expect(then.rest).toBe("");
			expect(
				[...first.said, ...then.said].map((one): unknown => JSON.parse(one)),
			).toEqual([
				{ channel: "steps", payload: { a: "1\n\ndata: 2" } },
				{ channel: "snapshot", version: "v1", payload: null },
			]);
		}
	});
});
