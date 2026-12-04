import { describe, expect, it } from "vitest";
import { LIVE_EDITOR_PAGES, liveEditorPages, touched } from "./editorPages.js";

describe("touched", () => {
	it("puts the Workspace shown first and keeps the rest in order", () => {
		expect(touched([], "a")).toEqual(["a"]);
		expect(touched(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
		const same = ["a", "b"];
		expect(touched(same, "a")).toBe(same);
	});
});

describe("liveEditorPages", () => {
	it("keeps the most recent few", () => {
		expect([...liveEditorPages(["e", "d", "c", "b", "a"], new Set())]).toEqual(
			["e", "d", "c"].slice(0, LIVE_EDITOR_PAGES),
		);
	});

	it("keeps every page on screen, whatever the count", () => {
		const live = liveEditorPages(["a", "b", "c", "d"], new Set(["x", "d"]), 3);
		expect([...live]).toEqual(["x", "d", "a"]);
		expect([
			...liveEditorPages(["a"], new Set(["x", "y", "z", "w"]), 3),
		]).toEqual(["x", "y", "z", "w"]);
	});
});
