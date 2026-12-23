/** What the menu and the buttons of a Workspace's or an Agent's row ask of main. */

import type { AgentId, WorkspaceId } from "../model/ids.js";
import { call, family } from "./calls.js";
import { agent, takes, workspace } from "./takes.js";

export const ROW_CALLS = family("rows", {
	/**
	 * Get rid of a workspace, whatever kind of workspace it is.
	 *
	 * **The one path.** The sidebar's close button, `Cmd+Q Shift+W` and
	 * `Cmd+Q X` on a workspace row all come here, because "close this" has to
	 * mean one thing: an ordinary workspace is closed, and a worktree is
	 * deleted — without a question when there is nothing in it to lose, and with
	 * the three-way one when there is. It answers nothing, because what happens
	 * next may be a question; the projection says how it ended.
	 */
	closeWorkspace: call<(workspaceId: string) => void, [WorkspaceId]>({
		heard: takes(["workspaceId", workspace]),
		phone: "acts",
	}),
	/**
	 * A terminal with the command of the Agent's own CLI for going on with its
	 * conversation typed, for the person to run: the row menu's 「CLI をター
	 * ミナルで開く」.
	 */
	openCliInTerminal: call<(agentId: string) => void, [AgentId]>({
		heard: takes(["agentId", agent]),
		phone: "acts",
	}),
	/**
	 * Choose a container on the Workspace's machine and attach it as its
	 * toolchain: the row menu's Attach Container…, which main answers with
	 * the quick pick (`DevHub: Attach Container…`).
	 */
	attachContainer: call<(workspaceId: string) => void, [WorkspaceId]>({
		heard: takes(["workspaceId", workspace]),
		phone: "acts",
	}),
});
