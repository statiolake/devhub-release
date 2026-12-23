import { aWorkspaceId } from "../../model/ids.testKit.js";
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
		expect(touched([], aWorkspaceId("a"))).toEqual(["a"]);
		expect(
			touched(
				[aWorkspaceId("a"), aWorkspaceId("b"), aWorkspaceId("c")],
				aWorkspaceId("c"),
			),
		).toEqual(["c", "a", "b"]);
		const same = [aWorkspaceId("a"), aWorkspaceId("b")];
		expect(touched(same, aWorkspaceId("a"))).toBe(same);
	});
});

describe("liveWorkspaces", () => {
	it("keeps the most recent few", () => {
		const recency = [
			aWorkspaceId("h"),
			aWorkspaceId("g"),
			aWorkspaceId("f"),
			aWorkspaceId("e"),
			aWorkspaceId("d"),
			aWorkspaceId("c"),
			aWorkspaceId("b"),
			aWorkspaceId("a"),
		];
		expect([...liveWorkspaces(recency, new Set())]).toEqual(
			recency.slice(0, LIVE_WORKSPACES),
		);
	});

	it("keeps every Workspace on screen, whatever the count", () => {
		const live = liveWorkspaces(
			[
				aWorkspaceId("a"),
				aWorkspaceId("b"),
				aWorkspaceId("c"),
				aWorkspaceId("d"),
			],
			new Set(["x", "d"].map(aWorkspaceId)),
			3,
		);
		expect([...live]).toEqual(["x", "d", "a"]);
		expect([
			...liveWorkspaces(
				[aWorkspaceId("a")],
				new Set(["x", "y", "z", "w"].map(aWorkspaceId)),
				3,
			),
		]).toEqual(["x", "y", "z", "w"]);
	});
});

describe("editorPagesWanted", () => {
	it("makes the page on screen, keeps the live ones that have one, and every one asked about", () => {
		const wanted = editorPagesWanted(
			new Set(["a", "b"].map(aWorkspaceId)),
			new Set(["b", "c"].map(aWorkspaceId)),
			new Set(["a"].map(aWorkspaceId)),
			new Set(["d"].map(aWorkspaceId)),
		);
		// `a` on screen is made; `b` lives and has a page; `c` has a page
		// but is no longer live; `d` is waited on.
		expect([...wanted].sort()).toEqual(["a", "b", "d"]);
	});

	it("makes no page for a live Workspace whose Editor was never shown", () => {
		expect([
			...editorPagesWanted(
				new Set(["a"].map(aWorkspaceId)),
				new Set(),
				new Set(),
				new Set(),
			),
		]).toEqual([]);
	});
});

describe("treesInWindow", () => {
	it("keeps the tree of an Editor page still there, its windows being its panes", () => {
		expect([
			...treesInWindow(
				new Set(["a"].map(aWorkspaceId)),
				new Set(["a", "c"].map(aWorkspaceId)),
			),
		]).toEqual(["a", "c"]);
	});
});
