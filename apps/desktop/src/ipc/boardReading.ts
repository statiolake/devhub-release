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

/**
 * The Agent a task names when its member is wanted, as main picked it
 * (`memberAgentOf` in `model/taskAgents.ts`): its member, and nobody else's in
 * its place. A task with none has none, whoever else is bound to it.
 */
export function memberAgent(task: TaskWire): TaskAgentWire | undefined {
	return task.agents.find((one) => one.agentId === task.memberAgentId);
}

/** The open task agent `agentId` is bound to, as the board has it. */
export function agentTask(
	board: Pick<OrchestratorBoardWire, "agentStates" | "tasks">,
	agentId: AgentId,
): TaskWire | undefined {
	const id = board.agentStates[agentId]?.taskId;
	return id === undefined
		? undefined
		: board.tasks.find((one) => one.id === id);
}

/**
 * What a task comes after and is not satisfied yet. Not its state: one
 * started all the same is at work with these still open.
 */
export function pendingBefore(
	task: Pick<TaskWire, "plan">,
): readonly PlanNodeWire[] {
	return task.plan.after.filter((one) => !one.satisfied);
}

/** Every escalation on the board: each is on one of its tasks. */
export function boardEscalations(
	board: OrchestratorBoardWire,
): readonly EscalationWire[] {
	return board.tasks.flatMap((task) => task.escalations);
}

/** The task's escalations the person is asked now. */
export function openEscalations(
	task: Pick<TaskWire, "escalations">,
): readonly EscalationWire[] {
	return task.escalations.filter((one) => one.state === "open");
}

/**
 * What stands on a task for the master (`whatStands`): its open escalations,
 * none while a trouble stands there.
 */
export function standingOn(
	task: Pick<TaskWire, "escalations" | "troubles">,
): Stands<EscalationWire, TroubleWire> {
	return whatStands(openEscalations(task), task.troubles ?? []);
}
