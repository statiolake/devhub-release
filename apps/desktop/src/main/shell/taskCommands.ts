/**
 * What DevHub runs for a task on the machine its Agent is on: git, in its
 * folder. It is one of the ports the Orchestrator is made with (`OrchestratorServicePorts`).
 */

import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { runtimeById } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import type { GitCommand } from "./git.js";
import { readCommit } from "./gitReadings.js";
import type { LateServices } from "./lateServices.js";
import { machineRanOn } from "../../model/taskAgents.js";

export interface TaskCommandsPorts {
	readonly services: Pick<LateServices, "orchestrator" | "tasks">;
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
}

export function taskCommands(
	ports: TaskCommandsPorts,
): Pick<OrchestratorServicePorts, "branchHeads"> {
	return {
		// Branches' heads, read with git in the folder of the agent the
		// task names (or not at all).
		branchHeads: async (taskId, branches) => {
			const { orchestrator, tasks } = ports.services;
			const agent =
				tasks.task(taskId) === undefined
					? undefined
					: orchestrator.tasks.pickAgent(taskId)?.agent;
			if (agent?.folder === undefined) return {};
			const git = await ports.gitCommand(runtimeById(machineRanOn(agent)));
			const heads: Record<string, string> = {};
			for (const branch of branches) {
				const head = await readCommit(git, agent.folder, branch, 10_000);
				if (head !== undefined) heads[branch] = head;
			}
			return heads;
		},
	};
}
