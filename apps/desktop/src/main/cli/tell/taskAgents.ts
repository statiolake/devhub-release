/**
 * The Agents a task holds, by the name a command gives one.
 */

import { listed } from "../../../model/cutText.js";
import { severalNamed } from "../../../model/severalNamed.js";
import { named } from "../../../model/idNames.js";
import type { AgentId } from "../../../model/ids.js";
import type { TellPorts } from "./ports.js";
import { taskMark, type TaskId } from "../../../model/orchestrationIds.js";
import type { TellCall } from "./call.js";
import type { Task } from "../../../model/tasks.js";
import { agentNow } from "../../../model/taskAgents.js";
import type { AgentOfTask } from "../../../model/taskPresence.js";
import { Refusal } from "../../../model/refusal.js";

type Ports = Pick<TellPorts, "orchestrator">;

/** The agents `task` holds that `name` names (`named`), else the one that had the id before a resume (`agentNow`). */
function heldAgents(
	ports: Ports,
	task: Task,
	name: string,
): readonly AgentOfTask[] {
	const held = ports.orchestrator.members.agentsOf(task);
	const found = named(
		held,
		name,
		(one) => one.id,
		(one) => one.name === name,
	);
	if (found.length > 0) return found;
	const now = agentNow([task], name);
	return held.filter((one) => one.id === now);
}

/** An agent named as `escalation edit` takes it: one the task holds, else an open one. */
export function boundAgentId(
	ports: Ports,
	call: TellCall,
	taskId: TaskId,
	name: string,
): AgentId {
	const held = heldAgents(ports, call.task(taskId), name);
	return held.length === 1 ? held[0]!.id : call.agent(name).id;
}

/**
 * An agent named as `task unbind` takes it: one the task's record holds,
 * open or not. The record is what is being
 * edited, so the agent need not be live (a closed fork stays bound).
 */
export function boundAgentOf(
	ports: Ports,
	call: TellCall,
	taskId: TaskId,
	name: string,
): AgentId {
	const task = call.task(taskId);
	const bound = heldAgents(ports, task, name);
	if (bound.length === 1) return bound[0]!.id;
	throw new Refusal(
		bound.length === 0
			? `${JSON.stringify(name)} は ${taskMark(taskId)} のエージェントではありません (エージェント: ${listed(
					ports.orchestrator.members.agentsOf(task).map((one) => one.id),
				)})。`
			: severalNamed(
					JSON.stringify(name),
					`${taskMark(taskId)} のエージェント ${String(bound.length)} 体`,
					bound.map((one) => one.id).join(", "),
				),
	);
}
