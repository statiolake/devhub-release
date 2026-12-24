/**
 * What DevHub runs for a task on the machine its Agent is on: the command a
 * wait of it is for, and git, in its folder. Each is one of the ports the
 * Orchestrator is made with (`OrchestratorServicePorts`).
 */

import { type CommandRun, commandSaid } from "../../model/gateTerms.js";
import { failureText } from "../../model/failure.js";
import type { OrchestratorServicePorts } from "../orchestrator/orchestratorService.js";
import { runtimeById } from "../runtime/registry.js";
import type { Runtime } from "../runtime/runtime.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, PortFailure } from "../terminal/ports.js";
import type { GitCommand } from "./git.js";
import { readCommit } from "./gitReadings.js";
import type { LateServices } from "./lateServices.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { machineRanOn } from "../../model/taskAgents.js";

export interface TaskCommandsPorts {
	readonly services: Pick<LateServices, "orchestrator" | "tasks">;
	readonly gitCommand: (runtime: Runtime) => Promise<GitCommand>;
}

/** A wait's command: only whether it exited 0 is read. */
const WAIT_COMMAND_LIMITS = {
	stdoutBytes: 16 * 1024,
	stderrBytes: 16 * 1024,
	overflow: { kind: "truncate" },
} as const;

export function taskCommands(
	ports: TaskCommandsPorts,
): Pick<OrchestratorServicePorts, "runWaitCommand" | "branchHeads"> {
	return {
		// A 待機 task's cmd: condition, on its agent's machine (or here),
		// in that machine's environment (`Runtime.environment`: here the
		// login environment a terminal gets, there the host's) — not an
		// empty one, whose PATH finds none of the person's tools.
		// How it ended, said: not found,
		// another exit, past its time, never ran.
		runWaitCommand: ({ command, machine, folder, timeoutMs }) => {
			const cancel = new CancellationToken();
			const exit = runtimeById(machine ?? THIS_MACHINE)
				.exec({
					argv: ["/bin/sh", "-c", command],
					...(folder === undefined ? {} : { cwd: folder }),
					// No env: the machine's own (`ExecRequest.env`). The
					// deadline runs from when the machine answered: its
					// connection is not the run's.
					deadline: OperationDeadline.in(timeoutMs),
					cancel,
					limits: WAIT_COMMAND_LIMITS,
				})
				.then(
					(result): CommandRun =>
						result.code === null
							? {
									kind: "not_run",
									reason: `シグナル ${result.signal ?? "?"} で止まった`,
								}
							: {
									kind: "exited",
									code: result.code,
									stderr: commandSaid(result.stderr.toString("utf8")),
								},
					(failure: unknown): CommandRun =>
						failure instanceof PortFailure && failure.code === "timed_out"
							? { kind: "timed_out" }
							: { kind: "not_run", reason: failureText(failure) },
				);
			return { exit, cancel: () => cancel.cancel() };
		},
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
