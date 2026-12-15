/**
 * A Workspace's group chat, as a kind of page (`ports.ts`,
 * `PageKindPort`; `docs/group-chat.md`): one per Workspace, its page
 * `group`, drawn on the Workspace's port (`shell/pageHost/GroupPage.tsx`
 * `GroupChatPage`). It is not owned by its pane: the conversation is the
 * Workspace's, and closing its last pane leaves it, listed in the picker.
 * Nothing about it can be lost by a close, so none is refused, and its end
 * is nothing to do.
 */

import type { PageKindPort } from "./ports.js";

/** The one group chat's page in every Workspace. */
export const GROUP_PAGE = "group";

export function groupPages(): PageKindPort {
	return {
		of: "group",
		pages: () => Promise.resolve([{ id: GROUP_PAGE, label: "グループ" }]),
		refusal: () => undefined,
		end: () => Promise.resolve(),
	};
}
