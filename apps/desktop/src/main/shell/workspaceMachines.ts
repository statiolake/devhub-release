/** Which machines the open Workspaces are on. */

import type { MachineId } from "../../model/machineId.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";

/** The machine a Workspace's folder — and therefore its Agents — is on. */
export function machineOf(
	model: AppModel,
	workspaceId: WorkspaceId,
): MachineId | undefined {
	const workspace = model.workspace(workspaceId);
	return workspace?.machine;
}

/** The machine one Agent runs on: its Workspace's. */
export function machineOfAgent(
	model: AppModel,
	agentId: AgentId,
): MachineId | undefined {
	const workspace = model.workspaceForAgent(agentId);
	return workspace?.machine;
}

/** The open Workspaces on `machine`. */
export function workspacesOn(
	model: AppModel,
	machine: MachineId,
): readonly WorkspaceId[] {
	return model.workspaces
		.filter((workspace) => workspace.machine === machine)
		.map((workspace) => workspace.id);
}

/** The machines with at least one Agent on them. */
export function agentMachines(model: AppModel): ReadonlySet<MachineId> {
	return new Set(
		model.workspaces
			.filter((workspace) => workspace.agents.length > 0)
			.map((workspace) => workspace.machine),
	);
}

/**
 * Every machine a Workspace is open on, this one always among them.
 *
 * This one always, because the tmux anchor is on it and because DevHub
 * itself runs there: a sweep or a socket migration that skipped it would leave the
 * app's own sessions behind.
 */
export function workspaceMachines(model: AppModel): readonly MachineId[] {
	const machines = new Set<MachineId>([THIS_MACHINE]);
	for (const workspace of model.workspaces) {
		machines.add(workspace.machine);
	}
	return [...machines];
}
