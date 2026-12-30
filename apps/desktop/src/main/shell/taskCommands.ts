/** What DevHub runs for a task on the machine its Agent is on. */

import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { runtimeById } from "../runtime/registry.js";
import { gitIn, type GitCommandOn } from "./git.js";
import { readCommit } from "./gitReadings.js";
import type { LateServices } from "./lateServices.js";
import { machineRanOn } from "../../model/taskAgents.js";

export interface TaskCommandsPorts {
	readonly services: Pick<LateServices, "orchestrator" | "tasks">;
	readonly gitCommand: GitCommandOn;
}

export function taskCommands(
	ports: TaskCommandsPorts,
): Pick<OrchestratorServicePorts, "branchHeads"> {
	return {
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
				const head = await readCommit(gitIn(git, agent.folder), branch, 10_000);
				if (head !== undefined) heads[branch] = head;
			}
			return heads;
		},
	};
}
