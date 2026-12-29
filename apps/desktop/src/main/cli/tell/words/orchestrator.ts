/**
 * The Orchestrator in an answer: its mode, what it reads of GitHub, and one
 * subject of it with what it needs (`status`, `board`).
 */

import { usageShareWords } from "../../../../model/usage.js";
import type { AgentId } from "../../../../model/ids.js";
import {
	modeDoes,
	type OrchestratorMode,
} from "../../../../model/orchestratorModes.js";
import { timeLength, countedWords } from "../../../../model/amounts.js";
import { escalationRef } from "../../../../model/raised.js";
import {
	ISSUE_LINK_KEY,
	type ItemInTasks,
} from "../../../orchestrator/invariant.js";
import {
	gitHubItemUrl,
	issueName,
	type KnownItem,
	pullStands,
	type PullSummary,
	stateSansDraft,
	inPopulation,
} from "../../../../model/github.js";
import { dateTime } from "../../../../model/clockTime.js";
import {
	firstReadingWords,
	type GitHubPollOutcome,
	apiLimited,
	limitedWords,
	rateVerdict,
	rateWords,
	GITHUB_API_NAMES,
} from "../../../../model/githubBudget.js";
import { openEscalations } from "../../../../ipc/boardReading.js";
import type { OrchestratorBoardWire } from "../../../../ipc/orchestratorBoard.js";
import type {
	StatusAgent,
	SubjectStatus,
} from "../../../orchestrator/boardWire.js";
import { statusTold } from "../../../../model/memberState.js";
import {
	notGivenWords,
	pollTimes,
	type GitHubStanding,
} from "../../../../model/githubHealth.js";
import { planWindowWords } from "../../../../model/usageClis.js";
import type { ModeSwitch } from "../../../orchestrator/modeSwitch.js";
import { pullState, type TellReview } from "./workspace.js";
import { raisedLines, taskDetailLines, taskLine } from "./task.js";
import { iso } from "./time.js";
import { nameAndId } from "../../../../model/idNames.js";

/** How a poll went. */
const POLL_WORDS: Readonly<Record<GitHubPollOutcome, string>> = {
	ok: "ok",
	failed: "failed",
	in_flight: "in flight",
};

/** The mode in an answer's data: itself, and whether that is a pause. */
export function modeJson(mode: OrchestratorMode): {
	readonly mode: OrchestratorMode;
	readonly paused: boolean;
} {
	return { mode, paused: mode === "off" };
}

/** The mode in words: what it does, and why when saving was automatic. */
export function modeLine({
	mode,
	autoSaving: auto,
}: Pick<ModeSwitch, "mode" | "autoSaving">): string {
	const does = modeDoes(mode, false);
	switch (mode) {
		case "full":
			return `mode: full: ${does}`;
		case "off":
			return `mode: off: ${does}いま成り立っていることは再開時に一度伝える。`;
		case "saving":
			return auto === undefined
				? `mode: saving (選択): ${does}`
				: `mode: saving (自動: ${planWindowWords(auto)}が ${usageShareWords(auto.usedPercent)}、節約のしきい値 ${String(auto.threshold)}%): ${does}リセットされると full に戻る。`;
	}
}

/** `orchestrator status`'s GitHub line: polling (in every mode), or idle and why. */
export function githubPollingLine(
	github: GitHubStanding,
	orchestratorAgentId: AgentId | undefined,
	now: number,
): string {
	const {
		state,
		apis,
		restPoll,
		boards,
		assigned,
		problem,
		problemAt,
		reading,
	} = github;
	const notGiven = notGivenWords(github);
	const { last, next } = pollTimes(github);
	const why =
		state === "idle"
			? orchestratorAgentId === undefined
				? " (リーダーなし)"
				: " (まだ追っていない)"
			: "";
	return [
		`GitHub polling: ${state}${why}`,
		...(assigned !== undefined
			? [
					boards.length === 0
						? "自分への割り当てなし: Project の登録なし (タスクがリンクするカードは読みます)"
						: countedWords(
								"Projects で自分に割り当てられた開いている項目",
								assigned,
							),
					...(notGiven === undefined ? [] : [notGiven]),
				]
			: state === "idle"
				? []
				: [
						`対象はまだ分かっていません${reading === undefined ? "" : `: ${firstReadingWords(reading)}`}`,
					]),
		...(boards.length === 0
			? []
			: [`Projects ${boards.map((one) => one.ref).join(" ")}`]),
		...(last === undefined
			? []
			: [
					`last GraphQL poll ${dateTime(last.at)} (${last.outcome === "failed" && problem !== undefined ? `failed: ${problem}` : POLL_WORDS[last.outcome]})`,
				]),
		...(restPoll === undefined
			? []
			: [
					`last REST poll ${dateTime(restPoll.at)} (${POLL_WORDS[restPoll.outcome]}${restPoll.problem === undefined ? "" : `: ${restPoll.problem}`})`,
				]),
		...(next === undefined
			? []
			: [`next poll ${typeof next === "number" ? dateTime(next) : next}`]),
		...(apis === undefined
			? []
			: (
					[
						[GITHUB_API_NAMES.rest, apis.rest],
						[GITHUB_API_NAMES.graphql, apis.graphql],
					] as const
				).flatMap(([name, api]) => {
					const limited = apiLimited(api, now);
					return [
						...(api.lastFailure === undefined
							? []
							: [
									`${name} last failure ${dateTime(api.lastFailure.at)}: ${api.lastFailure.reason.message}`,
								]),
						...api.rates.map(
							(rate) =>
								`${name} rate limit (${rate.resource}) ${rateWords(rate, rateVerdict(api, rate, now), dateTime)}`,
						),
						...(api.rates.length === 0 && limited !== undefined
							? [
									`${name} rate limit: 使える枠なし: ${limitedWords(limited, dateTime)}`,
								]
							: []),
					];
				})),
		...(problem === undefined
			? []
			: [
					`last error${problemAt === undefined ? "" : ` (since ${dateTime(problemAt)})`}: ${problem}`,
				]),
	].join(", ");
}

/** An item as `status --json` carries it: every field there, null when unknown. */
function itemJson({ item }: ItemInTasks): Record<string, unknown> {
	const { pull } = item;
	return {
		kind: itemWord(item),
		ref: itemToken(item),
		url: gitHubItemUrl(item),
		title: item.title,
		state: stateSansDraft(item.state),
		assigned: item.assignedToMe === true,
		inPopulation: inPopulation(item),
		projects: item.boards.map(({ ref, lane }) => ({ project: ref, lane })),
		pullRequest:
			item.kind !== "pull"
				? null
				: {
						number: item.number,
						url: gitHubItemUrl(item),
						state: item.state,
						// Not read yet: null (unknown), never none.
						...(pull === undefined
							? { review: null, unresolved: null, checks: null }
							: pullStands(pull)),
					},
	};
}

function itemWord({ kind }: Pick<KnownItem, "kind">): "pr" | "issue" {
	return kind === "pull" ? "pr" : "issue";
}

/** An item as a line names it: `issue=acme/app#1`, `pr=acme/app#9`. */
function itemToken(item: KnownItem): string {
	return `${itemWord(item)}=${issueName(item)}`;
}

/** `status --json`: one stable shape for a task, an item and an agent. */
export function subjectJson(
	found: SubjectStatus,
	workspace: TellReview | null | undefined,
): Record<string, unknown> {
	const agentJson = ({ agent, ws, needsAction }: StatusAgent) => ({
		id: agent.id,
		name: agent.name,
		ws,
		workspaceId: agent.workspaceId,
		status: statusTold(agent),
		managed: agent.managed,
		issue: agent.meta[ISSUE_LINK_KEY] ?? null,
		needsAction: needsAction ?? null,
	});
	switch (found.subject) {
		case "task":
			return {
				subject: "task",
				task: found.task,
				items: found.items.map(itemJson),
				agents: found.agents.map(agentJson),
			};
		case "item":
			return {
				subject: "item",
				item: itemJson(found.item),
				tasks: found.tasks,
			};
		case "agent":
			return {
				subject: "agent",
				agent: agentJson(found.agent),
				task: found.task ?? null,
				workspace: workspace ?? null,
				needsAction:
					found.needsAction === undefined
						? null
						: {
								kind: found.needsAction.kind,
								line: found.needsAction.line,
								since: iso(found.needsAction.since),
							},
			};
	}
}

function itemLines({ item }: ItemInTasks): string[] {
	const { pull } = item;
	return [
		`${itemToken(item)}「${item.title}」  ${item.state}, ${item.assignedToMe === true ? "自分に割り当て" : "自分に割り当てなし"}, ${inPopulation(item) ? "対象内" : "対象外"}  ${gitHubItemUrl(item)}`,
		`  lanes      ${item.boards.length === 0 ? "-" : item.boards.map((one) => `${one.ref} ${one.lane ?? "(none)"}`).join(", ")}`,
		`  pull req.  ${item.kind !== "pull" ? "none" : `#${String(item.number)} ${item.state}, ${pull === undefined ? "review 未読, unresolved 未読, checks 未読" : pullWords(pull)}`}`,
	];
}

/** `status`, as text: the same facts as `--json`. */
export function subjectText(
	found: SubjectStatus,
	workspace: TellReview | undefined,
	now: number,
): string {
	const agentLine = ({ agent, ws, needsAction }: StatusAgent) =>
		`${nameAndId(agent.name, agent.id)} ws=${ws} ${statusTold(agent)}${agent.managed ? ", managed" : ""}${needsAction === undefined ? "" : `, needs action: ${needsAction}`}`;
	switch (found.subject) {
		case "task":
			return [
				taskLine(found.task),
				...raisedLines(found.task, now),
				...taskDetailLines(found.task, now),
				...found.items.flatMap(itemLines),
				...(found.agents.length === 0
					? []
					: [
							"agents open:",
							...found.agents.map((one) => `  ${agentLine(one)}`),
						]),
				...openEscalations(found.task).map(
					(one) => `open question: ${escalationRef(one.id)} 「${one.title}」`,
				),
			].join("\n");
		case "item":
			return [
				...itemLines(found.item),
				found.tasks.length === 0
					? "tasks: リンクしているタスクなし"
					: `tasks: ${found.tasks.map(taskLine).join(", ")}`,
			].join("\n");
		case "agent": {
			const review = workspace;
			const startedOn = found.agent.agent.meta[ISSUE_LINK_KEY];
			return [
				agentLine(found.agent),
				found.task === undefined
					? "task: なし (task bind T A で付けてください)"
					: `task: ${taskLine(found.task)}`,
				...(startedOn === undefined ? [] : [`${startedOn} で開始`]),
				...(review === undefined
					? []
					: [
							`workspace  issue ${review.issue === null ? "none" : `#${String(review.issue.number)} ${review.issue.state}`}, pull request ${review.pullRequest === null ? "none" : `#${String(review.pullRequest.number)} ${pullState(review.pullRequest)}, review ${review.pullRequest.review}`}, unresolved ${review.conversations === null ? "-" : String(review.conversations.unresolved)}, checks ${review.checks === null ? "none" : review.checks.state}`,
						]),
				found.needsAction === undefined
					? "needs action: no"
					: `needs action: ${found.needsAction.kind} (${timeLength(now - found.needsAction.since)}前から)`,
			].join("\n");
		}
	}
}

/** `board`'s invariant part: every subject that needs action now, and why. */
export function needsActionLines(
	board: OrchestratorBoardWire,
	now: number,
): string[] {
	const list = board.needsAction;
	return [
		`needs action (${String(list.length)}):`,
		...list.map(
			(one) =>
				`  ${one.line}  [${timeLength(now - one.since, { language: "en" })}]`,
		),
	];
}

function pullWords(pull: PullSummary): string {
	const { review, unresolved, checks } = pullStands(pull);
	return `review ${review}, unresolved ${String(unresolved)}, checks ${checks}`;
}
