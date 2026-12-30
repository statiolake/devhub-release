/**
 * A Workspace's group chat, as a kind of page (`docs/group-chat.md`): one per
 * Workspace. The conversation is the Workspace's, so a close loses nothing.
 */

import type { AppModel } from "../../model/appModel.js";
import type { WorkspaceId } from "../../model/ids.js";
import { held } from "../../model/layoutShape.js";
import { PAGE_KIND } from "../../model/page.js";
import { newPage, pagesOfKind } from "../../model/workspacePages.js";
import type { PageKindPort } from "./ports.js";

/**
 * These pages follow the Workspace's Agents, a group there or none yet, since
 * each says who can join.
 */
export function holdingGroupPage(
	model: Pick<AppModel, "workspaces" | "pages">,
): readonly WorkspaceId[] {
	return model.workspaces
		.map((one) => one.id)
		.filter((id) => {
			const pages = model.pages(id);
			const shown = new Set(held(pages.layout));
			return pagesOfKind(pages, "group").some((one) => shown.has(one.id));
		});
}

export function groupPages(): PageKindPort<"group"> {
	return {
		kind: "group",
		pages: (_workspaceId, [known]) =>
			Promise.resolve([
				{
					page: known ?? newPage({ kind: "group" }),
					label: PAGE_KIND.group.word,
				},
			]),
	};
}
