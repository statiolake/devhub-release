/**
 * An open Agent or Workspace by the name a command line or a page gives it: the
 * model's own, or a refusal in words when none is open.
 */

import { workspaceAt } from "../../model/location.js";
import type { MachineFolder, MachineId } from "../../model/machineId.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { Workspace } from "../../model/workspace.js";
import type { AppModel } from "../../model/appModel.js";
import { Refusal } from "../../model/refusal.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";

export function openAgent(model: AppModel, id: AgentId): Agent {
	const agent = model.agent(id);
	if (!agent) throw new AgentNotOpen(id);
	return agent;
}

export function openWorkspace(model: AppModel, id: WorkspaceId): Workspace {
	const workspace = model.workspace(id);
	if (!workspace) throw new WorkspaceNotOpen(id);
	return workspace;
}

export function openWorkspaceAt(
	model: AppModel,
	place: MachineFolder,
): Workspace {
	const workspace = workspaceAt(model.workspaces, place);
	if (!workspace) {
		throw new Refusal(`${place.root} をルートとするワークスペースはありません`);
	}
	return workspace;
}

export function rootsOn(
	model: AppModel,
	machine: MachineId,
): readonly string[] {
	return model.workspaces
		.filter((workspace) => workspace.machine === machine)
		.map((workspace) => workspace.root);
}
