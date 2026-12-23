/**
 * The Agents a task holds, by the name a command gives one.
 */

import type { AgentId } from "../../../model/ids.js";
import type { TaskId } from "../../../model/orchestrationIds.js";
import type { TellCall } from "./call.js";
import { Refusal } from "../../../model/refusal.js";

/** The agents `task` holds that `name` names: by id, id prefix or name. */
function heldAgents(call: TellCall, taskId: TaskId, name: string) {
	return call
		.task(taskId)
		.agents.filter(
			(one) =>
				one.agentId === name ||
				one.name === name ||
				(name.length >= 4 && one.agentId.startsWith(name)),
		);
}

/** An agent named as `escalation edit` takes it: one the task holds, else an open one. */
export function boundAgentId(
	call: TellCall,
	taskId: TaskId,
	name: string,
): AgentId {
	const held = heldAgents(call, taskId, name);
	return held.length === 1 ? held[0]!.agentId : call.agent(name).id;
}

/**
 * An agent named as `task unbind` takes it: one the task's record holds,
 * by id, id prefix or name, open or not. The record is what is being
 * edited, so the agent need not be live (a closed fork stays bound).
 */
export function boundAgentOf(
	call: TellCall,
	taskId: TaskId,
	name: string,
): AgentId {
	const task = call.task(taskId);
	const bound = heldAgents(call, taskId, name);
	if (bound.length === 1) return bound[0]!.agentId;
	throw new Refusal(
		bound.length === 0
			? `${JSON.stringify(name)} は %${String(taskId)} のエージェントではありません (エージェント: ${task.agents.map((one) => one.agentId).join(", ") || "なし"})。`
			: `${JSON.stringify(name)} は %${String(taskId)} のエージェント ${String(bound.length)} 体に当たります。id で指定してください: ${bound.map((one) => one.agentId).join(", ")}。`,
	);
}
