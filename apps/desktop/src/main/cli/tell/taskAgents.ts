import { listed } from "../../../model/cutText.js";
import { severalNamed } from "../../../model/severalNamed.js";
import { named } from "../../../model/idNames.js";
import type { AgentId } from "../../../model/ids.js";
import type { TellPorts } from "./ports.js";
import { taskMark } from "../../../model/orchestrationNumbers.js";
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
	task: Task,
	name: string,
): AgentId {
	const held = heldAgents(ports, task, name);
	return held.length === 1 ? held[0]!.id : call.agent(name).id;
}

/**
 * One the task's record holds, open or not: the record is what is being edited
 * (a closed fork stays bound).
 */
export function boundAgentOf(ports: Ports, task: Task, name: string): AgentId {
	const bound = heldAgents(ports, task, name);
	if (bound.length === 1) return bound[0]!.id;
	throw new Refusal(
		bound.length === 0
			? `${JSON.stringify(name)} は ${taskMark(task.number)} のエージェントではありません (エージェント: ${listed(
					ports.orchestrator.members.agentsOf(task).map((one) => one.id),
				)})。`
			: severalNamed(
					JSON.stringify(name),
					`${taskMark(task.number)} のエージェント ${String(bound.length)} 体`,
					bound.map((one) => one.id).join(", "),
				),
	);
}
