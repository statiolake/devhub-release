/*
 * What the terminal page asks of main is checked where it is declared: a
 * request that is not one is refused before anything is laid out.
 */

import { describe, expect, it } from "vitest";
import { PANE_CALLS } from "./panes.js";
import { TERMINAL_SURFACE_CALLS } from "./terminalSurface.js";

const W1 = "550e8400-e29b-41d4-a716-4466554400b0";
const SURFACE = "agent:550e8400-e29b-41d4-a716-4466554400a0";

const area = {
	cols: 80,
	rows: 24,
	least: { cols: 10 },
	cell: { width: 8.5, height: 17 },
};

describe("what the terminal page asks", () => {
	it("is heard as it was asked", () => {
		expect(PANE_CALLS.paneShown.heard([W1, { ...area, more: 1 }])).toEqual([
			W1,
			area,
		]);
		expect(PANE_CALLS.paneAct.heard([W1, ["focus", "p1"]])).toEqual([
			W1,
			["focus", "p1"],
		]);
		expect(PANE_CALLS.paneDivide.heard([W1, 0, [0, 1], [40, 60]])).toEqual([
			W1,
			0,
			[0, 1],
			[40, 60],
		]);
	});

	it("is refused when it names no Workspace", () => {
		for (const heard of [
			() => PANE_CALLS.paneShown.heard([undefined, area]),
			() => PANE_CALLS.paneAct.heard([7, ["focus"]]),
			() => PANE_CALLS.paneDivide.heard([null, 0, [], []]),
		])
			expect(heard).toThrow("workspaceId is not");
	});

	it("is refused with an area that is not cells of a drawn font", () => {
		for (const wrong of [
			undefined,
			{ ...area, cols: 80.5 },
			{ ...area, rows: "24" },
			{ ...area, least: undefined },
			{ ...area, cell: { width: 0, height: 17 } },
			{ ...area, cell: { width: 8, height: Number.NaN } },
		])
			expect(() => PANE_CALLS.paneShown.heard([W1, wrong])).toThrow(
				"nothing was done",
			);
	});

	it("is refused with words or a border that are not", () => {
		for (const wrong of [undefined, "focus", ["focus", 1]])
			expect(() => PANE_CALLS.paneAct.heard([W1, wrong])).toThrow(
				"nothing was done",
			);
		for (const wrong of [
			["0", [], []],
			[0, [0, "1"], []],
			[0, [], undefined],
		])
			expect(() => PANE_CALLS.paneDivide.heard([W1, ...wrong])).toThrow(
				"nothing was done",
			);
	});
});

describe("what a terminal surface asks about its words", () => {
	it("is heard as it was asked", () => {
		const link = { kind: "file", path: "a.ts" } as const;
		expect(
			TERMINAL_SURFACE_CALLS.openTerminalLink.heard([SURFACE, link, true]),
		).toEqual([SURFACE, link, true]);
		expect(() =>
			TERMINAL_SURFACE_CALLS.openTerminalLink.heard([SURFACE, link, "yes"]),
		).toThrow("over is not true or false");
	});

	it("is refused without a surface, a path or a link", () => {
		expect(() =>
			TERMINAL_SURFACE_CALLS.terminalIssueContext.heard([undefined]),
		).toThrow("nothing was done");
		expect(() =>
			TERMINAL_SURFACE_CALLS.terminalFileThere.heard([SURFACE, 1]),
		).toThrow("nothing was done");
		for (const wrong of [
			null,
			undefined,
			{ kind: "url" },
			{ kind: "app", url: "x:" },
		])
			expect(() =>
				TERMINAL_SURFACE_CALLS.openTerminalLink.heard([SURFACE, wrong, true]),
			).toThrow("nothing was done");
	});
});
