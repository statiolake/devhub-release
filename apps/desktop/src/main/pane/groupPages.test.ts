import { aPageId, aPaneId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { PAGE_KIND } from "../../model/page.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
import { cover, newTab, single } from "../../model/layoutTree.js";
import { aNewPane, laidWith, pageOfPane } from "../../model/layout.testKit.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { groupPages, holdingGroupPage } from "./groupPages.js";

describe("a Workspace's group chat as a page", () => {
	it("is one per Workspace, not living in its pane, and never refuses a close", async () => {
		const port = groupPages();
		expect(port.kind).toBe("group");
		expect(PAGE_KIND.group.livesIn).toBe("workspace");
		expect(port.making).toBeUndefined();
		const pages = await port.pages(aWorkspaceId("w1"), []);
		expect(pages).toEqual([
			{
				page: { id: expect.any(String) as unknown, content: { kind: "group" } },
				label: "グループ",
			},
		]);
		// Known already, it is that one.
		expect(await port.pages(aWorkspaceId("w1"), [pages[0]!.page])).toEqual(
			pages,
		);
		expect(port.refusal).toBeUndefined();
	});

	it("follows its Workspace wherever the tree holds it, a tab behind or a page under another, whether a group is there or not", () => {
		const model = scratchModel();
		const group = pageOfPane("group");
		const put = (name: string, layout: WorkspaceLayout) => {
			const workspace = localWorkspace(`/dev/${name}`);
			model.addWorkspace(workspace);
			model.setPages(
				workspace.id,
				laidWith(layout, { [group]: { kind: "group" } }),
			);
			return workspace.id;
		};
		const shown = put("a", single(aNewPane("group")));
		const behind = put(
			"b",
			newTab(single(aNewPane("group")), aNewPane("r1"), true),
		);
		const under = put(
			"c",
			cover(single(aNewPane("group")), aPaneId("group"), aPageId("over")),
		);
		put("d", single(aNewPane("r1")));
		expect(holdingGroupPage(model)).toEqual([shown, behind, under]);
	});
});
