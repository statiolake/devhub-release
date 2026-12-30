import { aPaneId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { pane } from "./paneService.testKit.js";
import { panesTold } from "./panesTold.js";

const half = { width: 80, height: 40 };
const quarter = { width: 80, height: 20 };
const told = (panes: Parameters<typeof panesTold>[0]) =>
	[
		...panesTold(panes, (one) => `${String(one.tabPlace)} ${one.label}`, "/w"),
	].sort(([one], [other]) => one.localeCompare(other));

describe("what tells panes of one name apart", () => {
	it("is nothing for one that reads as no other", () => {
		expect(
			told([
				pane(aPaneId("a"), "%1", { left: 0, top: 0, ...half }),
				pane(
					aPaneId("b"),
					"%2",
					{ left: 80, top: 0, ...half },
					{ label: "vim · w" },
				),
				pane(aPaneId("c"), "%3", { left: 0, top: 0, ...half }, { tabPlace: 1 }),
			]),
		).toEqual([]);
	});

	it("is the command line and the folder where they differ, and the place only for what is still alike", () => {
		const shell = { command: "bash" };
		expect(
			told([
				pane(aPaneId("a"), "%1", { left: 0, top: 0, ...half }, {}, shell),
				pane(aPaneId("b"), "%2", { left: 80, top: 0, ...quarter }, {}, shell),
				pane(
					aPaneId("c"),
					"%3",
					{ left: 80, top: 20, ...quarter },
					{},
					{ ...shell, argv: "bash build.sh" },
				),
				pane(
					aPaneId("d"),
					"%4",
					{ left: 80, top: 20, ...quarter },
					{},
					{ ...shell, cwd: "/w/packages/w" },
				),
			]),
		).toEqual([
			["a", "bash · /w · 左"],
			["b", "bash · /w · 右上"],
			["c", "bash build.sh"],
			["d", "bash · packages/w"],
		]);
	});
});
