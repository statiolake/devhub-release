/**
 * What the leader is told of an act by another: a member's outside its own lane,
 * run or asked of it, and that a leader turn has dealt with something.
 */

import {
	taskMark,
	gateMark,
	type TaskId,
} from "../../../model/orchestrationIds.js";
import { OUTSIDE_RAISER } from "../../../model/screening.js";
import { escalationRef } from "../../../model/raised.js";
import type { TellPorts, TellAnswer } from "./ports.js";
import { cardOf, nounOf } from "../../../model/verbCards.js";
import type { TellCall } from "./call.js";
import type { TellCommand } from "./command.js";
import { commandSubjects } from "./subjects.js";
import { firstSaid } from "../../../model/cutText.js";

type Ports = Pick<TellPorts, "orchestrator">;

/** How verb `verb` is typed (`VerbCard.spelled`), or its name when it has no card. */
function spelledVerb(verb: string): string {
	return cardOf(verb)?.spelled ?? verb;
}

/** Who the caller is, for the leader's words: its agent id, or a caller that is no Agent. */
export function callerWords(call: TellCall): string {
	const id = call.caller?.agentId;
	return id === undefined ? OUTSIDE_RAISER : `メンバー ${id}`;
}

/** The task a member's words to the leader go on: its own, else the one it named. */
function leaderTaskOf(
	call: TellCall,
	command: TellCommand,
): TaskId | undefined {
	return call.sessionContext()?.task ?? commandSubjects(command).tasks[0];
}

/**
 * A member's act outside its own lane, run (`mayRun.ts`): the
 * leader told what it did, and the member that the leader was told.
 */
export function toldLeader(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
	answer: TellAnswer,
): TellAnswer {
	const task = leaderTaskOf(call, command);
	const spelled = spelledVerb(command.verb);
	const subjects = commandSubjects(command);
	const about = [
		...subjects.tasks.map(taskMark),
		...subjects.escalations.map((one) => escalationRef(one)),
		...subjects.gates.map(gateMark),
	].join(", ");
	if (task !== undefined)
		ports.orchestrator.lines.tellLeader(
			task,
			`${callerWords(call)} が ${spelled}${about === "" ? "" : ` (${about})`} を実行しました。ふだんリーダーが行う操作です。結果: ${firstSaid(answer.message)}\n計画に合わないなら直し、メンバーに伝えてください。`,
		);
	return {
		...answer,
		message: `${answer.message}\nこれはふだんリーダーが行う操作なので、リーダーにも伝えました。`,
	};
}

/**
 * A member's `task drop` / `task cleanup` (`mayRun.ts`): it
 * discards a task's agents and worktrees, so it is not run — the leader
 * is asked, and decides.
 */
export function askLeader(
	ports: Ports,
	call: TellCall,
	command: TellCommand,
): TellAnswer {
	const task = leaderTaskOf(call, command);
	const spelled = spelledVerb(command.verb);
	const target = commandSubjects(command).tasks[0];
	const typed = `devhub --tell ${spelled}${target === undefined ? "" : ` ${String(target)}`}${command.verb === "task-cleanup" && command.discard ? " --discard" : ""}`;
	if (task !== undefined)
		ports.orchestrator.lines.tellLeader(
			task,
			`${callerWords(call)} が ${typed} を求めています (タスクのエージェントとワークツリーを片付ける操作なので、DevHub は実行していません)。よければ ${typed} を実行し、しないならメンバーにそう伝えてください。`,
		);
	return {
		message: `${typed} はタスクを片付ける操作なので、実行せずにリーダーに伝えました。リーダーが決めます。この番を終えるか、ほかの作業を続けてください。`,
		data: null,
	};
}

/** The words the verbs of an agent are typed under. */
const AGENT_NOUNS: ReadonlySet<string> = new Set(["agent", "agent-access"]);

/**
 * A leader turn's change marks its subjects handled (its own or another's):
 * the tasks and escalations it names, and the task of an agent it
 * nudged, resumed or stopped.
 */
export function leaderTurnActed(ports: Ports, command: TellCommand): void {
	const subjects = commandSubjects(command);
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
