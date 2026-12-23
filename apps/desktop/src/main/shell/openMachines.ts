/**
 * This machine and every one an open Workspace is on, each once, with what
 * answers for it: where a parent folder can be trusted, and where transcripts
 * are read.
 */

import { homedir } from "node:os";
import type { AppModel } from "../../model/appModel.js";
import { workspaceLocation } from "../../model/location.js";
import { type MachineId, THIS_MACHINE } from "../../model/machineId.js";
import { runtimeFor } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";

export function openMachines(
	model: Pick<AppModel, "workspaces">,
): readonly (readonly [MachineId, Runtime])[] {
	const machines = new Map<MachineId, Runtime>([
		[
			THIS_MACHINE,
			runtimeFor(workspaceLocation({ kind: "local", path: homedir() })),
		],
	]);
	for (const workspace of model.workspaces) {
		const id = workspace.machine;
		if (machines.has(id)) continue;
		try {
			machines.set(id, runtimeFor(workspace.location));
		} catch {
			// Its runtime is not up yet: left out until it is.
		}
	}
	return [...machines];
}
