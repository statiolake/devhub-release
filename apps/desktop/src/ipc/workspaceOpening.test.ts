/** What the calls that open Workspaces hear of an Issue or a pull request. */

import { describe, expect, it } from "vitest";
import { itemAt } from "../model/github.testKit.js";
import { WORKSPACE_OPENING_CALLS } from "./workspaceOpening.js";

const PLACE = { kind: "local", path: "/dev/widget" };
const ITEM = itemAt("https://github.com/example/widget/pull/7");

describe("an item to assign", () => {
	const { heard } = WORKSPACE_OPENING_CALLS.prepareIssueFolder;

	it("is heard as it is", () => {
		expect(heard([{ item: ITEM, place: PLACE }])).toEqual([
			{ item: ITEM, place: PLACE },
		]);
	});

	it.each([
		"https://github.com/example/widget/pull/7",
		{ ...ITEM, owner: "../x" },
		{ ...ITEM, repository: "a b" },
		{ ...ITEM, number: 0 },
		{ ...ITEM, kind: "discussion" },
	])("is refused where GitHub has none such: %j", (item) => {
		expect(() => heard([{ item, place: PLACE }])).toThrow("nothing was done");
	});
});
