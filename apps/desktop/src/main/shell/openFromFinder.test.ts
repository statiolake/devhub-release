import { describe, expect, it } from "vitest";
import { finderOpen, type CliOpener } from "./openFromFinder.js";
import type { ControlOpenRequest } from "../cli/protocol.js";

/** A stand-in for `AppController`, recording what the CLI entry point was asked. */
function opener(): CliOpener & { calls: ControlOpenRequest[] } {
	const calls: ControlOpenRequest[] = [];
	return {
		calls,
		open(request) {
			calls.push(request);
			return Promise.resolve({ message: "open" });
		},
	};
}

describe("finderOpen", () => {
	it("is the `devhub <path>` entry point and nothing else", async () => {
		const controller = opener();

		await finderOpen(controller)("/tmp/notes.md");

		// The parity the whole design rests on: Finder and the CLI reach the
		// same function, so where a file lands cannot differ between them.
		expect(controller.calls).toEqual([
			{ kind: "open", path: "/tmp/notes.md", cwd: "/tmp" },
		]);
	});

	it("asks for no position and no wait marker, because Finder cannot mean either", async () => {
		const controller = opener();

		await finderOpen(controller)("/tmp/deep/file.txt");

		const request = controller.calls[0];
		expect(request?.position).toBeUndefined();
		expect(request?.waitMarkerPath).toBeUndefined();
	});

	it("composes the decomposed paths macOS hands out", async () => {
		const controller = opener();

		// "\u00e9" as e + combining acute, which is how macOS spells it on the
		// way in; everything downstream compares the path with workspace roots
		// that were composed.
		await finderOpen(controller)("/tmp/caf\u0065\u0301.md");

		expect(controller.calls[0]?.path).toBe("/tmp/caf\u00e9.md");
	});
});
