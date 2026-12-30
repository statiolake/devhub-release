/**
 * What is read off the orchestrator's board by more than one part of the window.
 */

import { whatStands, type Stands } from "../model/forMaster.js";
import type { AgentId } from "../model/ids.js";
import type {
	EscalationWire,
	PlanNodeWire,
	TaskAgentWire,
	TaskWire,
	OrchestratorBoardWire,
	TroubleWire,
} from "./orchestratorBoard.js";

/** As main picked it (`memberAgentOf`, `model/taskAgents.ts`). */
export function memberAgent(task: TaskWire): TaskAgentWire | undefined {
	return task.agents.find((one) => isTaskMember(task, one));
}

export function isTaskMember(
	task: Pick<TaskWire, "memberAgentId">,
	agent: Pick<TaskAgentWire, "agentId">,
): boolean {
	return agent.agentId === task.memberAgentId;
}

/** Whether main has published a board yet: before it has, one says nothing of what is open. */
export function boardPublished(
	board: Pick<OrchestratorBoardWire, "revision">,
): boolean {
	return board.revision !== 0;
}

export function agentTask(
	board: Pick<OrchestratorBoardWire, "agentStates" | "tasks">,
	agentId: AgentId,
): TaskWire | undefined {
	const id = board.agentStates[agentId]?.taskId;
	return id === undefined
		? undefined
		: board.tasks.find((one) => one.id === id);
}

/** What a task comes after that is not satisfied yet, whatever its state. */
export function pendingBefore(
	task: Pick<TaskWire, "plan">,
): readonly PlanNodeWire[] {
	return task.plan.after.filter((one) => !one.satisfied);
}

export function boardEscalations(
	board: OrchestratorBoardWire,
): readonly EscalationWire[] {
	return board.tasks.flatMap((task) => task.escalations);
}

export function openEscalations(
	task: Pick<TaskWire, "escalations">,
): readonly EscalationWire[] {
	return task.escalations.filter((one) => one.state === "open");
}

export function standingOn(
	task: Pick<TaskWire, "escalations" | "troubles">,
): Stands<EscalationWire, TroubleWire> {
	return whatStands(openEscalations(task), task.troubles ?? []);
}
