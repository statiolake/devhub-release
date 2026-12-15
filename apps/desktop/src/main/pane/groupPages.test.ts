import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/layoutTree.js";
import { GROUP_PAGE, groupPages } from "./groupPages.js";

describe("a Workspace's group chat as a page", () => {
	it("is one per Workspace, not owned by its pane, and never refuses a close", async () => {
		const port = groupPages();
		expect(port.of).toBe("group");
		expect(OWNED.group).toBe(false);
		expect(port.make).toBeUndefined();
		const pages = await port.pages("w1");
		expect(pages).toEqual([{ id: GROUP_PAGE, label: "グループ" }]);
		expect(port.refusal("w1", pages[0]!, [])).toBeUndefined();
	});
});
