/**
 * What the leader is told of an act by another, and that a leader turn has
 * dealt with something.
 */

import type { TaskId } from "../../../model/ids.js";
import { taskMark, gateMark } from "../../../model/orchestrationNumbers.js";
import { OUTSIDE_RAISER } from "../../../model/screening.js";
import { escalationRef } from "../../../model/raised.js";
import type { TellPorts, TellAnswer } from "./ports.js";
import { cardOf, nounOf } from "../../../model/verbCards.js";
import type { TellCall } from "./call.js";
import type { TellCommand } from "./command.js";
import { type Subjects, subjectsOf, typedSubjects } from "./subjects.js";
import { firstSaid } from "../../../model/cutText.js";

type Ports = Pick<TellPorts, "orchestrator" | "taskStore">;

function spelledVerb(verb: string): string {
	return cardOf(verb)?.spelled ?? verb;
}

/** As the leader is told of it. */
export function callerWords(call: TellCall): string {
	const id = call.caller?.agentId;
	return id === undefined ? OUTSIDE_RAISER : `メンバー ${id}`;
}

function leaderTaskOf(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
): TaskId | undefined {
	return call.sessionContext()?.taskId ?? subjectsOf(ports, command).tasks[0];
}

/** A member's act outside its own lane, run (`mayRun.ts`). */
export function toldLeader(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
	answer: TellAnswer,
): TellAnswer {
	const taskId = leaderTaskOf(ports, call, command);
	const spelled = spelledVerb(command.verb);
	const subjects = typedSubjects(command);
	const about = [
		...subjects.tasks.map(taskMark),
		...subjects.escalations.map(escalationRef),
		...subjects.gates.map(gateMark),
	].join(", ");
	if (taskId !== undefined)
		ports.orchestrator.lines.tellLeader(
			taskId,
			`${callerWords(call)} が ${spelled}${about === "" ? "" : ` (${about})`} を実行しました。ふだんリーダーが行う操作です。結果: ${firstSaid(answer.message)}\n計画に合わないなら直し、メンバーに伝えてください。`,
		);
	return {
		...answer,
		message: `${answer.message}\nこれはふだんリーダーが行う操作なので、リーダーにも伝えました。`,
	};
}

/**
 * A member's `task drop` or `task cleanup` (`mayRun.ts`), which the leader
 * decides.
 */
export function askLeader(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
): TellAnswer {
	const taskId = leaderTaskOf(ports, call, command);
	const spelled = spelledVerb(command.verb);
	const target = typedSubjects(command).tasks[0];
	const typed = `devhub --tell ${spelled}${target === undefined ? "" : ` ${String(target)}`}${command.verb === "task-cleanup" && command.discard ? " --discard" : ""}`;
	if (taskId !== undefined)
		ports.orchestrator.lines.tellLeader(
			taskId,
			`${callerWords(call)} が ${typed} を求めています (タスクのエージェントとワークツリーを片付ける操作なので、DevHub は実行していません)。よければ ${typed} を実行し、しないならメンバーにそう伝えてください。`,
		);
	return {
		message: `${typed} はタスクを片付ける操作なので、実行せずにリーダーに伝えました。リーダーが決めます。この番を終えるか、ほかの作業を続けてください。`,
		data: null,
	};
}

const AGENT_NOUNS: ReadonlySet<string> = new Set(["agent", "agent-access"]);

/**
 * A leader turn's change marks handled the tasks and escalations it names, and
 * the task of an Agent it named.
 */
export function leaderTurnActed(
	ports: Ports,
	command: TellCommand,
	subjects: Subjects,
): void {
	const c = command as unknown as Record<string, unknown>;
	const agent = AGENT_NOUNS.has(nounOf(command.verb) ?? "")
		? c["agent"]
		: undefined;
	ports.orchestrator.leaderTurns.leaderTurnActed({
		tasks: subjects.tasks,
		escalations: subjects.escalations,
		agents: typeof agent === "string" ? [agent] : [],
	});
}
