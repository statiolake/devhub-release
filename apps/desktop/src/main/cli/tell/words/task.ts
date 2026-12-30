import type { Members } from "../../../orchestrator/members.js";
import {
	CLOSES_UNASKED,
	DONE_CLOSES,
	AUTO_CLOSES,
	AUTO_DONE_TOO,
} from "../../../../model/escalationKinds.js";
import { lineTo } from "../../../../model/cutText.js";
import { stateIn } from "../../../../model/projectWorkflow.js";
import { standingOn, isTaskMember } from "../../../../ipc/boardReading.js";
import { taskMark } from "../../../../model/orchestrationNumbers.js";
import type { DoneMode } from "../../../../model/configTables/workflows.js";
import { shortId, agentMark } from "../../../../model/idNames.js";
import { cardClassOf } from "../../../../model/cardTree.js";
import { gitHubItemUrl } from "../../../../model/github.js";
import {
	ciMutedWords,
	escalationTag,
	troubleTag,
} from "../../../../model/raised.js";
import { agoWords, dateTime } from "../../../../model/clockTime.js";
import { TASK_MEMBER } from "../../../../model/taskMember.js";
import { STEP_UNDECIDED, workflowStepWords } from "../../../../model/wait.js";
import { taskStateWords, trustWaitWords } from "../../../../model/taskState.js";
import { stoppedSaid } from "../../../../model/stoppedAgent.js";
import { waitJudgedWords } from "../../../../model/waitVerdict.js";

import type { TaskWire } from "../../../../ipc/orchestratorBoard.js";
import { type Plan, taskRef } from "../../../../model/plan.js";
import {
	type Task,
	leftoverLine,
	unsentRequest,
} from "../../../../model/tasks.js";
import {
	memberInTheWay,
	ONE_AGENT_PER_TASK,
} from "../../../../model/taskAgents.js";
import { planLines } from "./plan.js";

/** `%12 確認中 「…」`. */
export function taskLine(
	task: Pick<TaskWire, "number" | "title" | "state">,
): string {
	return [
		taskMark(task.number),
		taskStateWords(task.state),
		`「${task.title}」`,
	].join(" ");
}

export function agentsLine(task: TaskWire): string {
	if (task.agents.length === 0) return "none";
	const line = task.agents
		.map(
			(one) =>
				`${isTaskMember(task, one) ? `${TASK_MEMBER} ` : ""}${one.name} (${shortId(one.agentId)}, ${one.live ? (one.status ?? "open") : stoppedSaid(one.name, one).brief})`,
		)
		.join(", ");
	return task.memberAgentId === undefined
		? `${line} — 担当なし: agent resume <agent> で続けさせるか、新しく始めてください`
		: line;
}

/**
 * The step a task is in, to an Agent (`docs/orchestrator.md`, "Reading and
 * entering").
 */
export function stepWords({
	reading,
	// Sent, and said, only for one not read.
	unread = { kind: "github" },
}: Pick<NonNullable<TaskWire["workflow"]>, "reading" | "unread">): string {
	return reading.kind === "matched"
		? reading.state.name
		: `${STEP_UNDECIDED}（${workflowStepWords(reading, unread, "message")}）`;
}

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

const DONE_LINES: Readonly<Record<DoneMode, string>> = {
	confirm: `task done: ここで使える (${DONE_CLOSES})`,
	self: `task done: ここで使える (done = "self": ${CLOSES_UNASKED})`,
	auto: `done = "auto": ${AUTO_CLOSES} (${AUTO_DONE_TOO})`,
};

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
					`マスターの依頼${unsentRequest(task) !== undefined ? " (まだ届けていない)" : ""}: ${lineTo(task.request.text, 200)}`,
				]),
		...(task.mayBeStale === undefined
			? []
			: [
					`古いかもしれません: ${task.mayBeStale.reasons.join("; ")} — task done か task drop で片付けてください`,
				]),
		...(task.cleanupHold === undefined
			? []
			: [
					`後片付けを保留 (${task.cleanupHold.what}: ${task.cleanupHold.why}): worktree に作業が残っています — task cleanup ${String(task.number)} --discard で捨てるか、コミットと push をしてから task cleanup ${String(task.number)}`,
					...task.cleanupHold.leftovers.map((one) => `  ${leftoverLine(one)}`),
				]),
		...(task.waitVerdict === undefined
			? []
			: [
					`${waitJudgedWords(task.waitVerdict, dateTime)} (${agentMark(task.waitVerdict.agentId)})`,
				]),
	];
}

/**
 * What stands on a task for the master, a line each: `? !N 「…」 asked 3m ago`,
 * `? trouble N 「…」 asked 3m ago`.
 */
export function raisedLines(task: TaskWire, now: number): string[] {
	const stands = standingOn(task);
	return [
		...stands.troubles.map(
			(one) => `? ${troubleTag(one)} asked ${agoWords(now - one.at, "en")}`,
		),
		...stands.escalations.map(
			(one) =>
				`? ${escalationTag(one)} asked ${agoWords(now - one.question.at, "en")}`,
		),
	];
}

/**
 * What stands in the way of a start of an agent for `task`. A name one of its
 * agents has is the same member started twice, from one notice given twice.
 */
export function memberProblem(
	members: Pick<Members, "agentsOf" | "starting">,
	task: Task,
	name: string | undefined,
	missing: string[],
): void {
	if (members.starting(task.id)) {
		missing.push(
			`${taskMark(task.number)} のエージェントをいま始めているところです。${ONE_AGENT_PER_TASK}なので、2 体目は始めません。始まったら task show ${String(task.number)} で見られます`,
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
		`${taskMark(task.number)} にはもうエージェント “${name}” がいます (${shortId(same.id)}、${same.open !== undefined ? `開いている: agent send ${shortId(same.id)} --text "…" で届きます` : `停止: agent resume ${shortId(same.id)} で続けられます`})。同じ名前のエージェントは 2 体目を始めません。会話を引き継がせずに替えるなら別の --name にしてください`,
	);
}

const OTHERS_UNTOUCHED =
	"ほかのタスクに移したエージェントとその worktree には触れていません。";

/**
 * What a close's or a held cleanup's put-away covers, where its steps are not
 * carried to the answer.
 */
export const CLEANUP_SCOPE = `このタスクに付いているエージェントは止め、このタスクだけのワークスペースの worktree は消しました (なければ何もしていません)。${OTHERS_UNTOUCHED}`;

/**
 * What the cleanup did (`finishTaskWork`'s steps), never a stop or a removal
 * that did not happen. Undefined: nothing puts work away here.
 */
export function cleanupWords(steps: readonly string[] | undefined): string {
	if (steps === undefined) return "";
	if (steps.length === 0)
		return `止めたエージェントも消した worktree もありません (このタスクに付いて動いているエージェントはいませんでした)。${OTHERS_UNTOUCHED}`;
	return `後片付け: ${steps.map((one) => `${one}。`).join("")}${OTHERS_UNTOUCHED}`;
}

/** Said beside a start, an assign or a resume, which goes on all the same. */
export function waitingWords(plan: Plan, task: Task): string {
	const pending = plan.pending(taskRef(task.id));
	if (pending.length === 0) return "";
	return `\n${taskMark(task.number)} は、計画でその前にある ${pending.map((one) => plan.words(one)).join(", ")} が未了のまま進みます。順序がもう要らなければ計画を直してください (task gate remove <g>、task after ${String(task.number)} <node> --remove)。`;
}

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
				pull.ciMuted === undefined ? "" : ` — ${ciMutedWords(pull.ciMuted.by)}`
			}`,
		);
	return `\n${lines.join("\n")}${task.cardsHold === undefined ? "" : `\n待機: ${task.cardsHold}`}`;
}
