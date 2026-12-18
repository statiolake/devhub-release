import { describe, expect, it } from "vitest";
import {
	LIVE_WORKSPACES,
	editorPagesWanted,
	liveWorkspaces,
	touched,
	treesInWindow,
} from "./livePages.js";

describe("touched", () => {
	it("puts the Workspace shown first and keeps the rest in order", () => {
		expect(touched([], "a")).toEqual(["a"]);
		expect(touched(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
		const same = ["a", "b"];
		expect(touched(same, "a")).toBe(same);
	});
});

describe("liveWorkspaces", () => {
	it("keeps the most recent few", () => {
		const recency = ["h", "g", "f", "e", "d", "c", "b", "a"];
		expect([...liveWorkspaces(recency, new Set())]).toEqual(
			recency.slice(0, LIVE_WORKSPACES),
		);
	});

	it("keeps every Workspace on screen, whatever the count", () => {
		const live = liveWorkspaces(["a", "b", "c", "d"], new Set(["x", "d"]), 3);
		expect([...live]).toEqual(["x", "d", "a"]);
		expect([
			...liveWorkspaces(["a"], new Set(["x", "y", "z", "w"]), 3),
		]).toEqual(["x", "y", "z", "w"]);
	});
});

describe("editorPagesWanted", () => {
	it("makes the page on screen, keeps the live ones that have one, and every one asked about", () => {
		const wanted = editorPagesWanted(
			new Set(["a", "b"]),
			new Set(["b", "c"]),
			new Set(["a"]),
			new Set(["d"]),
		);
		// `a` on screen is made; `b` lives and has a page; `c` has a page
		// but is no longer live; `d` is waited on.
		expect([...wanted].sort()).toEqual(["a", "b", "d"]);
	});

	it("makes no page for a live Workspace whose Editor was never shown", () => {
		expect([
			...editorPagesWanted(new Set(["a"]), new Set(), new Set(), new Set()),
		]).toEqual([]);
	});
});

describe("treesInWindow", () => {
	it("keeps the tree of an Editor page still there, its windows being its panes", () => {
		expect([...treesInWindow(new Set(["a"]), new Set(["a", "c"]))]).toEqual([
			"a",
			"c",
		]);
	});
});
