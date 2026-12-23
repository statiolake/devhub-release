/*
 * What the window's document says of itself is checked where it is declared
 * (`window.ts`, `commandLine.ts`): what is not that is refused before main
 * reads it.
 */

import { describe, expect, it } from "vitest";
import { COMMAND_LINE_CALLS, COMMAND_RUN_CALLS } from "./commandLine.js";
import {
	type ContentFocusWire,
	type KeyboardCheckWire,
	WINDOW_CALLS,
} from "./window.js";

describe("where the document's focus went", () => {
	const { heard } = WINDOW_CALLS.contentFocused;

	it("is heard for every region there is", () => {
		const regions: ContentFocusWire["region"][] = [
			{ kind: "sidebar" },
			{ kind: "agents" },
			{ kind: "tree" },
			{ kind: "editor" },
			{ kind: "picker" },
			{ kind: "page", of: "terminal", terminal: true },
		];
		for (const region of regions)
			expect(heard([{ region, placed: false, more: 1 }])).toEqual([
				{ region, placed: false },
			]);
	});

	it("is refused when it is no region, or does not say who moved it", () => {
		for (const wrong of [
			undefined,
			null,
			{ region: { kind: "sidebar" } },
			{ region: { kind: "elsewhere" }, placed: true },
			{ region: { kind: "toString" }, placed: true },
			{ region: { kind: "page", of: "terminal" }, placed: true },
			{
				region: { kind: "page", of: "nothing", terminal: false },
				placed: true,
			},
		])
			expect(() => heard([wrong])).toThrow("nothing was done");
	});
});

describe("a side button of the mouse", () => {
	const { heard } = WINDOW_CALLS.walkHistory;

	it("says which way, over what, and the tab of a browser pane", () => {
		const browser = { kind: "page", of: "browser", terminal: false } as const;
		const tab = { workspaceId: "550e8400-e29b-41d4-a716-4466554400b0", tab: 2 };
		expect(heard([{ direction: "back", region: browser, tab }])).toEqual([
			{ direction: "back", region: browser, tab },
		]);
		const over = {
			direction: "forward",
			region: { kind: "tree" },
			tab: undefined,
		};
		expect(heard([over])).toEqual([over]);
		for (const wrong of [
			undefined,
			{ direction: "up", region: { kind: "tree" } },
			{ direction: "back", region: { kind: "elsewhere" } },
			{ direction: "back", region: browser, tab: { tab: 2 } },
		])
			expect(() => heard([wrong])).toThrow("nothing was done");
	});
});

describe("how a placement held", () => {
	const { heard } = WINDOW_CALLS.keyboardChecked;
	const missed: KeyboardCheckWire = {
		kind: "missed",
		region: "agents",
		sequence: 3,
		active: "body",
		documentFocused: true,
		home: undefined,
		afterMs: 40,
	};

	it("is heard as it was said", () => {
		expect(heard([{ kind: "held" }])).toEqual([{ kind: "held" }]);
		expect(heard([missed])).toEqual([missed]);
	});

	it("is refused when it does not say where the focus is instead", () => {
		for (const wrong of [
			undefined,
			{ kind: "lost" },
			{ ...missed, active: undefined },
			{ ...missed, sequence: "3" },
			{ ...missed, home: 1 },
		])
			expect(() => heard([wrong])).toThrow("nothing was done");
		expect(() => WINDOW_CALLS.keyboardLanded.heard(["3"])).toThrow(
			"nothing was done",
		);
	});
});

describe("a line", () => {
	it("is typed where output has a place unless it says so", () => {
		const { heard } = COMMAND_RUN_CALLS.runCommandLine;
		expect(heard(["new_workspace"])).toEqual(["new_workspace", undefined]);
		expect(() => heard(["new_workspace", "yes"])).toThrow(
			"said is not true or false",
		);
		expect(heard(["new_workspace", true])).toEqual(["new_workspace", true]);
	});

	it("is refused when it is not text", () => {
		expect(() => COMMAND_RUN_CALLS.runCommandLine.heard([7])).toThrow(
			"nothing was done",
		);
		expect(() => COMMAND_LINE_CALLS.commandLineTyped.heard([])).toThrow(
			"nothing was done",
		);
		for (const wrong of [[], ["split"], ["split", "right"], ["split", [1]]])
			expect(() => COMMAND_LINE_CALLS.runBoundCommand.heard(wrong)).toThrow(
				"nothing was done",
			);
	});
});
