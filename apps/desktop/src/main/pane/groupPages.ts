/**
 * A Workspace's group chat, as a kind of page (`ports.ts`,
 * `PageKindPort`; `docs/group-chat.md`): one per Workspace, its page
 * `group`, drawn on the Workspace's port (`shell/pageHost/GroupPage.tsx`
 * `GroupChatPage`). It is not owned by its pane: the conversation is the
 * Workspace's, and closing its last pane leaves it, listed in the picker.
 * Nothing about it can be lost by a close, so none is refused, and its end
 * is nothing to do.
 */

import type { AppModel } from "../../model/appModel.js";
import type { WorkspaceId } from "../../model/ids.js";
import { held } from "../../model/layoutShape.js";
import { pageKindWords } from "../../model/pageKinds.js";
import type { PageKindPort } from "./ports.js";

/** The one group chat's page in every Workspace. */
export const GROUP_PAGE = "group";

/**
 * The Workspaces whose tree holds the group's page: whose page follows the
 * Workspace's Agents, a group there or none yet, since it says who can join.
 */
export function holdingGroupPage(
	model: Pick<AppModel, "workspaces" | "terminalLayout">,
): readonly WorkspaceId[] {
	return model.workspaces
		.map((one) => one.id)
		.filter((id) => {
			const layout = model.terminalLayout(id);
			return (
				layout !== undefined && held(layout).some((page) => page.of === "group")
			);
		});
}

export function groupPages(): PageKindPort<"group"> {
	return {
		of: "group",
		pages: () =>
			Promise.resolve([{ id: GROUP_PAGE, label: pageKindWords("group") }]),
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
