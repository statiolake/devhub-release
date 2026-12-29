import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import type { PageId } from "../../model/pageId.js";
import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/pageKinds.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { GROUP_PAGE, groupPages, holdingGroupPage } from "./groupPages.js";

describe("a Workspace's group chat as a page", () => {
	it("is one per Workspace, not owned by its pane, and never refuses a close", async () => {
		const port = groupPages();
		expect(port.of).toBe("group");
		expect(OWNED.group).toBe(false);
		expect(port.make).toBeUndefined();
		const pages = await port.pages(aWorkspaceId("w1"));
		expect(pages).toEqual([{ id: GROUP_PAGE, label: "グループ" }]);
		expect(port.refusal(aWorkspaceId("w1"), pages[0]!, [])).toBeUndefined();
	});

	it("follows its Workspace wherever the tree holds it, a tab behind or a page under another, whether a group is there or not", () => {
		const model = scratchModel();
		const [shown, behind, under, none] = ["a", "b", "c", "d"].map((name) => {
			const workspace = localWorkspace(`/dev/${name}`);
			model.addWorkspace(workspace);
			return workspace.id;
		});
		const tab = (id: PageId, of: "group" | "terminal") => ({
			root: { kind: "pane", id, of } as const,
			focused: id,
		});
		const put = (id: typeof shown, layout: WorkspaceLayout) => {
			model.setTerminalLayout(id!, layout);
		};
		put(shown, { tabs: [tab(aPageId("p1"), "group")], active: 0 });
		put(behind, {
			tabs: [tab(aPageId("p1"), "terminal"), tab(aPageId("p2"), "group")],
			active: 0,
		});
		put(under, {
			tabs: [
				{
					root: {
						kind: "pane",
						id: aPageId("p1"),
						of: "terminal",
						under: [{ id: aPageId(GROUP_PAGE), of: "group" }],
					},
					focused: aPageId("p1"),
				},
			],
			active: 0,
		});
		put(none, { tabs: [tab(aPageId("p1"), "terminal")], active: 0 });
		expect(holdingGroupPage(model)).toEqual([shown, behind, under]);
	});
});
