/**
 * A task in an answer.
 */

import { taskMark } from "../../../../model/orchestrationIds.js";
import type { DoneMode } from "../../../../model/configTables/workflows.js";
import { shortId } from "../../../../model/idNames.js";
import { cardClassOf } from "../../../../model/cardTree.js";
import { gitHubItemUrl } from "../../../../model/github.js";
import {
	raisedRef,
	troubleRef,
	escalationRef,
} from "../../../../model/raised.js";
import { agoWords, dateTime } from "../../../../model/clockTime.js";
import { PRIMARY_MEMBER } from "../../../../model/primaryMember.js";
import { workflowStepWords } from "../../../../model/wait.js";
import { taskStateWords, trustWaitWords } from "../../../../model/taskState.js";
import { waitJudgedWords } from "../../../../model/waitVerdict.js";
import { whatStands } from "../../../../model/forMaster.js";
import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { type Plan, taskRef } from "../../../../model/plan.js";
import type { AgentOfTask } from "../../../../model/taskPresence.js";
import type { Task } from "../../../../model/tasks.js";
import type { TaskRole } from "../../../../model/taskAgents.js";
import { leftoverLine } from "../../../../model/tasks.js";
import { planLines } from "./plan.js";
import { Refusal } from "../../../../model/refusal.js";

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

/** A task's agents, its primary marked (主担当), or that it has none. */
export function agentsLine(task: TaskWire): string {
	if (task.agents.length === 0) return "none";
	const line = task.agents
		.map(
			(one) =>
				`${one.agentId === task.primaryAgentId ? `${PRIMARY_MEMBER} ` : ""}${one.name} (${shortId(one.agentId)}, ${one.live ? (one.status ?? "open") : one.resumable ? "停止、再開可" : "stopped"})`,
		)
		.join(", ");
	return task.primaryAgentId === undefined
		? `${line} — 主担当なし: task primary ${String(task.id)} <agent> で決めてください`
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
	const state = reading.kind === "matched" ? reading.state : undefined;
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
	confirm: "task done: ここで使える (マスターの「完了」でタスクが閉じる)",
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
					`マスターの依頼${task.request.sentAt === undefined ? " (まだ届けていない)" : ""}: ${task.request.text.replace(/\s+/gu, " ").slice(0, 200)}`,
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
		...(task.done === undefined
			? []
			: [
					`done ${dateTime(task.done.at)}${task.done.note === undefined ? "" : `: ${task.done.note}`}`,
				]),
	];
}

/**
 * The role a start binds its agent as, given with `--task` (the parser
 * requires it there, `roleOnTask`, `issueRole`): a start that binds with
 * none given is DevHub's own trouble, never a guess.
 */
export function roleOf(role: TaskRole | undefined): TaskRole {
	if (role === undefined)
		throw new Refusal(
			"--primary or --secondary is required to bind the agent to its task (DevHub reached the bind without it).",
		);
	return role;
}

/**
 * What stands on a task for the master (`whatStands`: its one trouble,
 * else its open escalations), one line each, in one form whatever it is:
 * `? !N 「…」 asked 3m ago`,
 * `? trouble N 「…」 asked 3m ago`.
 */
export function raisedLines(task: TaskWire, now: number): string[] {
	const stands = whatStands(
		task.escalations.filter((one) => one.state === "open"),
		task.troubles ?? [],
	);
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
 * A start of an agent for `task` under the name one of its agents has,
 * open or resumable: the same member started twice (two
 * "member-1" on one task, from one notice given twice). Refused, with the
 * way on to the one there; another role is another `--name`.
 */
export function sameMemberProblem(
	task: Task,
	agents: readonly AgentOfTask[],
	name: string | undefined,
	missing: string[],
): void {
	if (name === undefined) return;
	const same = agents.find(
		(one) => one.name === name && (one.open !== undefined || one.resumable),
	);
	if (same === undefined) return;
	missing.push(
		`${taskMark(task.id)} にはもうエージェント “${name}” がいます (${shortId(same.id)}${same.record.agentId === task.primary ? `、${PRIMARY_MEMBER}` : ""}、${same.open !== undefined ? `開いている: agent send ${shortId(same.id)} --text "…" で届きます` : `停止: agent resume ${shortId(same.id)} で続けられます`})。同じ名前のエージェントは 2 体目を始めません。別の役割なら別の --name にしてください`,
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
					: ` — CI の失敗は通知しない (${raisedRef(pull.ciMuted.by)} で承認、失敗が一度消えるまで)`
			}`,
		);
	return `\n${lines.join("\n")}${task.cardsHold === undefined ? "" : `\n待機: ${task.cardsHold}`}`;
}
