/**
 * An open Agent or Workspace by the name a command line or a page gives it
 * (its id, a Workspace's folder on its machine): the model's own, or a
 * refusal in words when none is open.
 */

import type { MachineId } from "../../model/machineId.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import type { AppModel } from "../../model/appModel.js";
import { Refusal } from "../../model/refusal.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";

/** The open Agent `id`. */
export function openAgent(model: AppModel, id: string): Agent {
	const agent = model.agent(parseAgentId(id));
	if (!agent) throw new AgentNotOpen(id);
	return agent;
}

/** The open Workspace `id`. */
export function openWorkspace(model: AppModel, id: string): Workspace {
	const workspace = model.workspace(parseWorkspaceId(id));
	if (!workspace) throw new WorkspaceNotOpen(id);
	return workspace;
}

/** The one Workspace rooted at a path on a machine: `rootsOn`'s inverse. */
export function openWorkspaceAt(
	model: AppModel,
	root: string,
	machine: MachineId,
): Workspace {
	const workspace = model.workspaces.find(
		(candidate) => candidate.root === root && candidate.machine === machine,
	);
	if (!workspace) {
		throw new Refusal(`${root} をルートとするワークスペースはありません`);
	}
	return workspace;
}

/**
 * The roots of the open Workspaces **on one machine**.
 *
 * Machine-scoped for the same reason `terminalProfileFor` is: `/srv/app` on
 * two computers is two folders, and a matcher handed both roots answers one
 * of them with the other's Workspace. That is not a near miss — it is a
 * file from this Mac opened into a window showing somebody's server, or the
 * reverse, and neither of them says anything is wrong.
 */
export function rootsOn(
	model: AppModel,
	machine: MachineId,
): readonly string[] {
	return model.workspaces
		.filter((workspace) => workspace.machine === machine)
		.map((workspace) => workspace.root);
}
