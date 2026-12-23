/**
 * What the picker's questions wait for (`pickerLookups.ts`): one at a time,
 * and a sentence for the one that took too long only.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REPOSITORY_LOOKUP_DEADLINE_MS } from "../runtime/cadence.js";
import type { CancellationToken } from "../terminal/ports.js";
import { deadlinedLookup, PickerLookups } from "./pickerLookups.js";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

/** A lookup that ends only when it is told to stop. */
function untilCancelled(cancel: CancellationToken): Promise<never> {
	return new Promise((_, reject) => {
		cancel.onCancelled(() => {
			reject(new Error("stopped"));
		});
	});
}

/** The sentence a page is told of a failure. */
function sentence(error: unknown): string {
	return (error as { readonly wire: { readonly summary: string } }).wire
		.summary;
}

describe("what a question waits for", () => {
	it("is the answer when it comes in time", async () => {
		await expect(
			new PickerLookups().bounded("example/widget", () =>
				Promise.resolve("here"),
			),
		).resolves.toBe("here");
	});

	it("ends, unasked for, when another question starts one", async () => {
		const lookups = new PickerLookups();
		const first = lookups
			.bounded("example/widget", untilCancelled)
			.catch(sentence);
		const second = lookups.bounded("example/gadget", () =>
			Promise.resolve("there"),
		);
		await expect(first).resolves.toBe("検索はキャンセルされました。");
		await expect(second).resolves.toBe("there");
	});

	it("ends when its question goes away, one with no deadline too", async () => {
		const lookups = new PickerLookups();
		const said = expect(lookups.run(untilCancelled)).rejects.toThrow("stopped");
		lookups.cancel();
		await said;
	});

	it("says what was not found in time", async () => {
		const slow = deadlinedLookup("example/widget", untilCancelled).catch(
			sentence,
		);
		await vi.advanceTimersByTimeAsync(REPOSITORY_LOOKUP_DEADLINE_MS);
		await expect(slow).resolves.toContain("example/widget が");
	});
});
