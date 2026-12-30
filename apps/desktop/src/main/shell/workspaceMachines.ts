import type { MachineId } from "../../model/machineId.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";

export function machineOf(
	model: AppModel,
	workspaceId: WorkspaceId,
): MachineId | undefined {
	const workspace = model.workspace(workspaceId);
	return workspace?.machine;
}

/**
 * None when its Workspace has gone, and no session either: the Workspace's
 * close killed it on the way out.
 */
export function machineOfAgent(
	model: AppModel,
	agentId: AgentId,
): MachineId | undefined {
	const workspace = model.workspaceForAgent(agentId);
	return workspace?.machine;
}

export function workspacesOn(
	model: AppModel,
	machine: MachineId,
): readonly WorkspaceId[] {
	return model.workspaces
		.filter((workspace) => workspace.machine === machine)
		.map((workspace) => workspace.id);
}

export function agentMachines(model: AppModel): ReadonlySet<MachineId> {
	return new Set(
		model.workspaces
			.filter((workspace) => workspace.agents.length > 0)
			.map((workspace) => workspace.machine),
	);
}

/**
 * This one always among them: the tmux anchor is on it, and a sweep or a socket
 * migration that skipped it would leave DevHub's own sessions behind.
 */
export function workspaceMachines(model: AppModel): readonly MachineId[] {
	const machines = new Set<MachineId>([THIS_MACHINE]);
	for (const workspace of model.workspaces) {
		machines.add(workspace.machine);
	}
	return [...machines];
}
