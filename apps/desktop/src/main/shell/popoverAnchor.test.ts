import { describe, expect, it } from "vitest";
import { popoverAnchorOf } from "./popoverAnchor.js";

describe("a control's area, as main takes it from a page", () => {
	it("takes a rectangle, and null as there being none", () => {
		expect(popoverAnchorOf({ x: 900, y: 6, width: 28, height: 26 })).toEqual({
			x: 900,
			y: 6,
			width: 28,
			height: 26,
		});
		expect(popoverAnchorOf(null)).toBeUndefined();
	});

	it("refuses what is not one, rather than reading it as none", () => {
		expect(() => popoverAnchorOf(undefined)).toThrow(/rectangle or null/);
		expect(() => popoverAnchorOf({ x: 1, y: 2, width: 3 })).toThrow(
			/rectangle or null/,
		);
		expect(() =>
			popoverAnchorOf({ x: Number.NaN, y: 2, width: 3, height: 4 }),
		).toThrow(/rectangle or null/);
		expect(() => popoverAnchorOf({ x: 1, y: 2, width: 0, height: 4 })).toThrow(
			/has none/,
		);
	});
});
