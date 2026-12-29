/**
 * A task in an answer.
 */

import { DONE_YES } from "../../../../model/escalationKinds.js";
import { lineTo } from "../../../../model/cutText.js";
import { stateIn } from "../../../../model/projectWorkflow.js";
import { standingOn } from "../../../../ipc/boardReading.js";
import { taskMark, type TaskId } from "../../../../model/orchestrationIds.js";
import type { DoneMode } from "../../../../model/configTables/workflows.js";
import { shortId } from "../../../../model/idNames.js";
import { cardClassOf } from "../../../../model/cardTree.js";
import { gitHubItemUrl } from "../../../../model/github.js";
import {
	raisedRef,
	troubleRef,
	escalationRef,
	ciMutedWords,
} from "../../../../model/raised.js";
import { agoWords, dateTime } from "../../../../model/clockTime.js";
import { TASK_MEMBER } from "../../../../model/taskMember.js";
import { workflowStepWords } from "../../../../model/wait.js";
import { taskStateWords, trustWaitWords } from "../../../../model/taskState.js";
import { waitJudgedWords } from "../../../../model/waitVerdict.js";

import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { type Plan, taskRef } from "../../../../model/plan.js";
import type { AgentOfTask } from "../../../../model/taskPresence.js";
import type { Task } from "../../../../model/tasks.js";
import { memberInTheWay } from "../../../../model/taskAgents.js";
import { leftoverLine } from "../../../../model/tasks.js";
import { planLines } from "./plan.js";

/** `%12 確認中 「…」`: a task on one line, its state by the one function. */
export function taskLine(
	task: Pick<TaskWire, "id" | "title" | "state">,
): string {
	return [
		taskMark(task.id),
		taskStateWords(task.state),
		`「${task.title}」`,
	].join(" ");
}

/** A task's agents, its member marked (担当), or that it has none. */
export function agentsLine(task: TaskWire): string {
	if (task.agents.length === 0) return "none";
	const line = task.agents
		.map(
			(one) =>
				`${one.agentId === task.memberAgentId ? `${TASK_MEMBER} ` : ""}${one.name} (${shortId(one.agentId)}, ${one.live ? (one.status ?? "open") : one.resumable ? "停止、再開可" : "stopped"})`,
		)
		.join(", ");
	return task.memberAgentId === undefined
		? `${line} — 担当なし: agent resume <agent> で続けさせるか、新しく始めてください`
		: line;
}

/**
 * The step a task is in, to an Agent: every task with a workflow is in some
 * step, so one that matches none, or is not decided yet, says so, with why
 * (docs/orchestrator.md, "Reading and entering").
 */
export function stepWords({
	reading,
	// Sent, and said, only for one not read.
	unread = { kind: "github" },
}: Pick<NonNullable<TaskWire["workflow"]>, "reading" | "unread">): string {
	return reading.kind === "matched"
		? reading.state.name
		: `ステップ未確定（${workflowStepWords(reading, unread, "message")}）`;
}

/** The step a task is in, what is done there, and where it can go while in none, a line each. */
function workflowLines(
	workflow: NonNullable<TaskWire["workflow"]>,
): readonly string[] {
	const { project, reading, candidates = [] } = workflow;
	const state = stateIn(reading);
	return [
		`workflow (${project}): ${stepWords(workflow)}`,
		...(state?.instruction === undefined ? [] : [state.instruction]),
		...(state?.done === undefined ? [] : [DONE_LINES[state.done]]),
		...(candidates.length === 0
			? []
			: [`workflow candidates: ${candidates.join(", ")}`]),
	];
}

/** How a task is done in a step, by its `done`. */
const DONE_LINES: Readonly<Record<DoneMode, string>> = {
	confirm: `task done: ここで使える (マスターの「${DONE_YES}」でタスクが閉じる)`,
	self: 'task done: ここで使え、すぐにタスクを閉じる (done = "self": マスターは確かめない)',
	auto: 'done = "auto": この状態で DevHub がタスクを自分で閉じる (ここでの task done もすぐ閉じる)',
};

/** A task's links, agents, wait and staleness, a line each. */
export function taskDetailLines(task: TaskWire, now: number): string[] {
	return [
		...(task.workflow === undefined ? [] : workflowLines(task.workflow)),
		...(task.issue === undefined
			? []
			: [
					`issue: ${gitHubItemUrl(task.issue)}`,
					...((task.pulls ?? []).length === 0
						? []
						: [`pull requests: ${task.pulls!.map(gitHubItemUrl).join(" ")}`]),
				]),
		`agents: ${agentsLine(task)}`,
		...(task.trustWait === undefined
			? []
			: [`start: ${trustWaitWords(task.trustWait)}`]),
		...planLines(task, now),
		...(task.request === undefined
			? []
			: [
					`マスターの依頼${task.request.sentAt === undefined ? " (まだ届けていない)" : ""}: ${lineTo(task.request.text, 200)}`,
				]),
		...(task.mayBeStale === undefined
			? []
			: [
					`古いかもしれません: ${task.mayBeStale.reasons.join("; ")} — task done か task drop で片付けてください`,
				]),
		...(task.cleanupHold === undefined
			? []
			: [
					`後片付けを保留 (${task.cleanupHold.what}: ${task.cleanupHold.why}): worktree に作業が残っています — task cleanup ${String(task.id)} --discard で捨てるか、コミットと push をしてから task cleanup ${String(task.id)}`,
					...task.cleanupHold.leftovers.map((one) => `  ${leftoverLine(one)}`),
				]),
		...(task.waitVerdict === undefined
			? []
			: [
					`${waitJudgedWords(task.waitVerdict, dateTime)} (agent=${shortId(task.waitVerdict.agentId)})`,
				]),
	];
}

/**
 * What stands on a task for the master (`whatStands`: its one trouble,
 * else its open escalations), one line each, in one form whatever it is:
 * `? !N 「…」 asked 3m ago`,
 * `? trouble N 「…」 asked 3m ago`.
 */
export function raisedLines(task: TaskWire, now: number): string[] {
	const stands = standingOn(task);
	return [
		...stands.troubles.map(
			(one) =>
				`? ${troubleRef(one.id)} 「${one.title}」 asked ${agoWords(now - one.at, "en")}`,
		),
		...stands.escalations.map(
			(one) =>
				`? ${escalationRef(one.id)} 「${one.title}」 asked ${agoWords(now - one.question.at, "en")}`,
		),
	];
}

/**
 * What stands in the way of a start of an agent for `task`: its member is
 * open (`memberInTheWay`), or the name is one an agent of it has, open or
 * resumable (the same member started twice, from one notice given twice).
 * Refused, with the way on to the one there.
 */
export function memberProblem(
	members: {
		agentsOf(task: Task): readonly AgentOfTask[];
		/** A start of an agent for it is in flight. */
		starting(id: TaskId): boolean;
	},
	task: Task,
	name: string | undefined,
	missing: string[],
): void {
	if (members.starting(task.id)) {
		missing.push(
			`${taskMark(task.id)} のエージェントをいま始めているところです。1 つのタスクのエージェントは 1 体なので、2 体目は始めません。始まったら task show ${String(task.id)} で見られます`,
		);
		return;
	}
	const agents = members.agentsOf(task);
	const inTheWay = memberInTheWay(task, (id) =>
		agents.some((one) => one.record.agentId === id && one.open !== undefined),
	);
	if (inTheWay !== undefined) {
		missing.push(inTheWay);
		return;
	}
	if (name === undefined) return;
	const same = agents.find(
		(one) => one.name === name && (one.open !== undefined || one.resumable),
	);
	if (same === undefined) return;
	missing.push(
		`${taskMark(task.id)} にはもうエージェント “${name}” がいます (${shortId(same.id)}、${same.open !== undefined ? `開いている: agent send ${shortId(same.id)} --text "…" で届きます` : `停止: agent resume ${shortId(same.id)} で続けられます`})。同じ名前のエージェントは 2 体目を始めません。会話を引き継がせずに替えるなら別の --name にしてください`,
	);
}

/** What is said beside every cleanup of what it left alone. */
const OTHERS_UNTOUCHED =
	"ほかのタスクに移したエージェントとその worktree には触れていません。";

/**
 * What a close's or a held cleanup's put-away covers, where its steps are
 * not carried to the answer: only what is still the task's.
 *
 */
export const CLEANUP_SCOPE = `このタスクに付いているエージェントは止め、このタスクだけのワークスペースの worktree は消しました (なければ何もしていません)。${OTHERS_UNTOUCHED}`;

/**
 * What a drop's cleanup did, as it did it (`finishTaskWork`'s steps): each
 * stop, removal and what was left, or that there was none — never a stop
 * or a removal that did not happen. An
 * agent moved to another task is no longer the dropped one's: said, as
 * what was not touched. No steps at all: nothing puts work away here.
 */
export function cleanupWords(steps: readonly string[] | undefined): string {
	if (steps === undefined) return "";
	if (steps.length === 0)
		return `止めたエージェントも消した worktree もありません (このタスクに付いて動いているエージェントはいませんでした)。${OTHERS_UNTOUCHED}`;
	return `後片付け: ${steps.map((one) => `${one}。`).join("")}${OTHERS_UNTOUCHED}`;
}

/**
 * What is before an open task in the plan and not done, said beside a start,
 * an assign or a resume that goes on all the same (`agent new`, `issue assign`,
 * `resumeTaskAgent`); empty when nothing is.
 */
export function waitingWords(plan: Plan, task: Task): string {
	const pending = plan.pending(taskRef(task.id));
	if (pending.length === 0) return "";
	return `\n${taskMark(task.id)} は、計画でその前にある ${pending.map((one) => plan.words(one)).join(", ")} が未了のまま進みます。順序がもう要らなければ計画を直してください (task gate remove <g>、task after ${String(task.id)} <node> --remove)。`;
}

/** `waitingWords` with the answer to a start as it is typed: one given past the slots and carried out now is not said again. */
export function waitSaid(
	ports: { orchestrator: { tasks: { plan(): Plan } } },
	call: { readonly background: boolean },
	task: Task | undefined,
): string {
	return task === undefined || call.background
		? ""
		: waitingWords(ports.orchestrator.tasks.plan(), task);
}

/**
 * A task's cards as lines (`model/cardTree.ts`): its Issue with its pull
 * requests under it, its class and their states as last read. Nothing for a task
 * with no Issue.
 */
export function cardTreeWords(task: TaskWire): string {
	const issue = task.issue;
	if (issue === undefined) return "";
	const read = (said: string | undefined) => ` (${said ?? "未読"})`;
	const lines = [
		"cards:",
		`  ${gitHubItemUrl(issue)}${read(cardClassOf(issue))}`,
	];
	for (const pull of task.pulls ?? [])
		lines.push(
			`    └ ${gitHubItemUrl(pull)}${read(pull.state)}${
				pull.ciMuted === undefined
					? ""
					: ` — ${ciMutedWords(raisedRef(pull.ciMuted.by))}`
			}`,
		);
	return `\n${lines.join("\n")}${task.cardsHold === undefined ? "" : `\n待機: ${task.cardsHold}`}`;
}
