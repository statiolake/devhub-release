import { describe, expect, it } from "vitest";
import { InvariantWatch } from "./invariantWatch.js";

describe("the watch", () => {
	it("has no ladder: nothing re-sends a line on its own", () => {
		const watch = new InvariantWatch({ now: () => 5 });
		expect(
			(watch as unknown as Record<string, unknown>)["ladder"],
		).toBeUndefined();
	});
});
