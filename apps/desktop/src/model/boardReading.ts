/**
 * What is read off the orchestrator's board by more than one part of the window.
 */

import type { AgentId } from "./ids.js";
import type {
  EscalationWire,
  PlanNodeWire,
  TaskAgentWire,
  TaskWire,
  OrchestratorBoardWire,
} from "../ipc/orchestratorBoard.js";

/**
 * The Agent a task names when its member is wanted, as main picked it
 * (`primaryOf` in `model/taskAgents.ts`): its primary, and nobody else's in
 * its place. A task with none has none, whoever else is bound to it.
 */
export function primaryAgent(task: TaskWire): TaskAgentWire | undefined {
  return task.agents.find((one) => one.agentId === task.primaryAgentId);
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
