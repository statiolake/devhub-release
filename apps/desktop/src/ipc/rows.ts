/** What the menu and the buttons of a Workspace's or an Agent's row ask of main. */

import type { AgentId, WorkspaceId } from "../model/ids.js";
import { call, family } from "./calls.js";
import { agent, takes, workspace } from "./takes.js";

export const ROW_CALLS = family("rows", {
	/**
	 * By the one path, whatever kind it is (`closeWorkspaceOrWorktree`). It
	 * answers nothing, because what happens next may be a question; the projection
	 * says how it ended.
	 */
	closeWorkspace: call<(workspaceId: WorkspaceId) => void>({
		heard: takes(["workspaceId", workspace]),
		phone: "acts",
	}),
	/**
	 * A terminal with the command of the Agent's own CLI for going on with its
	 * conversation typed, for the person to run: the row menu's 「CLI をター
	 * ミナルで開く」.
	 */
	openCliInTerminal: call<(agentId: AgentId) => void>({
		heard: takes(["agentId", agent]),
		phone: "acts",
	}),
	/**
	 * The row menu's Attach Container…, which main answers with the quick pick
	 * (`DevHub: Attach Container…`).
	 */
	attachContainer: call<(workspaceId: WorkspaceId) => void>({
		heard: takes(["workspaceId", workspace]),
		phone: "acts",
	}),
});
