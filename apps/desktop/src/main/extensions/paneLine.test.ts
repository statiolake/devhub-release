/** What a `pane` line of an extension's would do, as the broker is told it (`paneLine.ts`). */

import { describe, expect, it } from "vitest";
import { readPaneLine } from "./paneLine.js";

const nothing = { workspace: null, wholeWindow: false, starts: null };

describe("a pane line, read for who may run it", () => {
	it("starts nothing when it arranges, or opens a plain shell or a page", () => {
		for (const words of [
			["list"],
			["zoom", "rpane0001"],
			["split", "right", "--size", "40%", "--focus"],
			["split", "down", "--kind", "editor"],
		])
			expect(readPaneLine(words), words.join(" ")).toEqual(nothing);
	});

	it("says the program a new pane runs, however the command is given", () => {
		for (const words of [
			["split", "right", "--", "marker", "--flag"],
			["tab", "new", "--", "marker"],
		])
			expect(readPaneLine(words), words.join(" ")).toEqual({
				...nothing,
				starts: { program: "marker" },
			});
	});

	it("says an Agent, and a pane like the one beside it, which may be one", () => {
		for (const words of [
			["tab", "new", "--kind", "agent"],
			["split", "down", "--kind", "agent", "--profile", "claude"],
			["split", "down", "--same"],
		])
			expect(readPaneLine(words), words.join(" ")).toEqual({
				...nothing,
				starts: { program: null },
			});
	});

	it("says the Workspace it names, and that a question is the whole window's", () => {
		expect(readPaneLine(["list", "--workspace", "w2"])).toEqual({
			...nothing,
			workspace: "w2",
		});
		expect(readPaneLine(["asks"])).toEqual({ ...nothing, wholeWindow: true });
	});

	it("is nothing to judge when it does not read", () => {
		expect(readPaneLine(["no-such-verb"])).toBeNull();
	});
});
