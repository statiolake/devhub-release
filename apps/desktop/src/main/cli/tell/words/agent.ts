/**
 * An Agent in an answer.
 */

import { isClosing } from "../../../../model/close.js";
import { SETTINGS_FILE_NAME } from "../../../../model/workspaceSettings.js";
import type { StatusTaskRef } from "../../../orchestrator/boardWire.js";
import type { TellWorkspace } from "../ports.js";
import type { EntryId } from "../../../../model/conversation.js";
import { type AgentMetaPair, pairsOf } from "../../../../model/agentMeta.js";
import type { TellConversation } from "../conversation.js";
import { agentMark, nameAndId } from "../../../../model/idNames.js";
import type {
	AgentId,
	SessionId,
	AgentProfileId,
} from "../../../../model/ids.js";
import type { Agent } from "../../../../model/agent.js";
import type {
	AgentPresentation,
	AgentProfileKind,
} from "../../../../model/agentProfile.js";
import type { AgentStatus } from "../../../../model/agentStatus.js";
import { timeLength } from "../../../../model/amounts.js";
import { formatRate } from "../../../../model/tokenFigures.js";
import type { AgentFailureCode } from "../../../../model/agentFailure.js";
import { agentFailureSummary } from "../../../../model/agentFailureWords.js";
import type { TaskId } from "../../../../model/orchestrationIds.js";
import {
	parseGitHubItemUrl,
	gitHubItemUrl,
	ITEM_URL_FORMS,
} from "../../../../model/github.js";
import {
	PARENT_KEY,
	PARENT_IS,
	LEADERS_PARENT,
} from "../../../../model/ownSessions.js";
import { requestName, type RequestView } from "./request.js";
import { taskLine } from "./task.js";
import { agoWords, dateTime } from "../../../../model/clockTime.js";
import { TASK_MEMBER } from "../../../../model/taskMember.js";
import type { NeedsActionKind } from "../../../../model/condition.js";
import { STATE_KINDS } from "../../../orchestrator/events.js";
import type { TaskAgentPick } from "../../../../model/taskAgents.js";
import { type TellSwitchedProfile } from "../../../shell/agentProfiles.js";
import {
	ISSUE_LINK_KEY,
	type AgentInTasks,
} from "../../../orchestrator/invariant.js";
import { Refusal } from "../../../../model/refusal.js";
import { unfollowedRefusal } from "../../../../model/turns.js";
import { DEFAULT_READ_LAST } from "../../../../model/verbCards.js";
import { ANSWERED_IN_DEVHUB } from "../../../../model/requestChoices.js";

/** An Agent or a Workspace, once it is put under the Orchestrator. */
export const nowManaged = (one: Pick<Agent | TellWorkspace, "name" | "id">) =>
	`${nameAndId(one.name, one.id)} を Orchestrator の管理下に置きました。`;

/** The line that says something to an open Agent. */
export const sendLine = (id: string) =>
	`devhub --tell agent send ${id} --text "…"`;

/** A prompt given to an Agent that starts: held until it takes one. */
export const PROMPT_WHEN_READY = "準備ができたらプロンプトを伝えます";

/**
 * `unfollowedRefusal` to whoever ran a command: an Agent among them, which
 * types into no Agent's pane and has the person to ask.
 */
export function unfollowedTold(what: string): string {
	return `${unfollowedRefusal(what)}エージェントは、マスターに会話で頼んでください (devhub --tell term … はエージェントのペーンには使えません)。`;
}

/**
 * Whether an Agent runs, in the words `--tell` says it in: its close first
 * (`Close`; `close-failed`: it did not finish), then, before it has started,
 * its launch (`launch-failed`: `failure` says why, and the person tries it
 * again or closes it).
 */
export type TellAgentControl =
	| "running"
	| "closing"
	| "close-failed"
	| "launching"
	| "launch-failed";

export function controlOf(agent: Agent): TellAgentControl {
	const { close, launch } = agent;
	if (isClosing(agent)) return "closing";
	if (close.kind === "failed") return "close-failed";
	if (launch === undefined) return "running";
	return launch.kind === "failed" ? "launch-failed" : "launching";
}

/** The refusal an Agent's pane is still showing, as `--tell` says it: why it exited or broke. */
export function shownAgentFailure({
	failure,
}: Agent):
	| { readonly code: AgentFailureCode; readonly detail: string }
	| undefined {
	return failure === undefined
		? undefined
		: {
				code: failure.code,
				detail: failure.reason?.message ?? agentFailureSummary(failure.code),
			};
}

/** An Agent's failure as one key, so "the same failure" is one comparison. */
export function failureKey(
	agent: Agent,
	conversation: TellConversation | undefined,
): string | undefined {
	const broken = conversation?.failure();
	if (broken !== undefined) return `broken: ${broken}`;
	const failure = shownAgentFailure(agent);
	return failure && `${failure.code}: ${failure.detail}`;
}

/**
 * One Agent as `agent show --json` writes it, and `agent list --json` as each
 * row. A stable shape: every key is always there, `null` where
 * there is nothing to say (a terminal Agent has no transcript; a CLI that
 * reports no context has none).
 */
export interface TellAgentStatus {
	readonly id: AgentId;
	readonly name: string;
	readonly kind: AgentProfileKind;
	readonly profile: AgentProfileId;
	readonly presentation: AgentPresentation;
	/** Its own key/value pairs; `{}` when it has none. */
	readonly meta: Readonly<Record<string, string>>;
	/** Under the orchestrator's management (`agent manage`, `--managed`). */
	readonly managed: boolean;
	/** Its idle CLI is stopped to free memory (`ConversationReading.asleep`). */
	readonly asleep: boolean;
	/** The model it runs on (`--model`); null: its arguments name none. */
	readonly model: string | null;
	/** The model its start chose (`--model`); null: none was. */
	readonly chosenModel: string | null;
	/** Its profile's own `--model`; null: none. */
	readonly profileModel: string | null;
	/**
	 * How it stands against the invariant: settled or not, what of it
	 * needs the leader's action, and the open
	 * task it is bound to. Null while no
	 * orchestrator service reads it. Its whole state: `status`.
	 */
	readonly invariant: {
		readonly settled: boolean;
		/** What of it needs the leader's action. */
		readonly needsAction: NeedsActionKind | null;
		/** The open task it is bound to. */
		readonly task: TaskId | null;
	} | null;
	readonly workspace: Pick<TellWorkspace, "id" | "name" | "root">;
	/** working, background, waiting, idle, error, unknown. */
	readonly status: AgentStatus;
	/** Why its row is marked unread; null: it is not. What the caller has not read is `unread`. */
	readonly unreadReason: AgentStatus | null;
	/** Since when it has been in `status`, as DevHub saw it. */
	readonly statusSince: string | null;
	/** When its status or its activity last changed, as DevHub saw it. */
	readonly lastActivityAt: string | null;
	readonly activity: string | null;
	/** A GUI Agent's turn: none, running, rewinding, connecting, broken. */
	readonly turn: string | null;
	readonly control: TellAgentControl;
	/** Why it exited or broke, when it did. */
	readonly failure: string | null;
	readonly requests: {
		readonly questions: number;
		/** Answered in DevHub, by the person, only. */
		readonly permissions: number;
		readonly open: readonly Pick<
			RequestView,
			"id" | "kind" | "answerable" | "text"
		>[];
	} | null;
	/** Output entries after what the caller last read, and where to read from. */
	readonly unread: {
		readonly entries: number;
		/** Pass to `agent read --since`; null: read with --last. */
		readonly since: string | null;
		readonly cursor: EntryId | null;
	} | null;
	readonly context: {
		readonly tokens: number;
		readonly window: number | null;
		readonly percent: number | null;
	} | null;
	readonly promptCache: {
		readonly ttlSeconds: number;
		readonly expiresAt: string | null;
		readonly cold: boolean | null;
		readonly hitRatio: number | null;
		readonly misses: number;
		readonly autoCompactAt: string | null;
	} | null;
	/** The open task it is bound to, and its state. Null: none. */
	readonly task: StatusTaskRef | null;
}

/** What `wait --any` answers of one Agent. */
export interface AgentNews {
	readonly agentId: AgentId;
	readonly name: string;
	readonly status: AgentStatus;
	/** As its conversation says it itself (`TellConversation.turn`); null: none to read. */
	readonly turn: ReturnType<TellConversation["turn"]> | null;
	readonly reasons: readonly ("output" | "request" | "failure")[];
	readonly unread: number;
	readonly since: string | null;
	readonly cursor: EntryId | null;
	readonly requests: readonly Pick<RequestView, "id" | "kind" | "answerable">[];
	readonly failure: string | null;
}

/** One `wait --any` answer, as a line: who, why, and how to read it. */
export function newsLine(news: AgentNews): string {
	const why = [
		news.reasons.includes("output")
			? `新しい項目 ${String(news.unread)} 件、番が終了`
			: undefined,
		...news.requests.map((request) =>
			request.answerable
				? requestName(request)
				: `${requestName(request)} (${ANSWERED_IN_DEVHUB}です。マスターに伝えてください)`,
		),
		news.failure === null ? undefined : `失敗: ${news.failure}`,
	].filter((part) => part !== undefined);
	return `${nameAndId(news.name, news.agentId)} は ${news.status}: ${why.join("; ")}。cursor ${news.cursor ?? "-"}。読むには: devhub --tell agent read ${news.agentId} ${news.since === null ? `--last ${String(DEFAULT_READ_LAST)}` : `--since ${news.since}`}`;
}

/** The meta key on a started agent naming who started it, and in what context. */
export const STARTED_BY_KEY = "started-by";

/** `role=reviewer parent=ab12`, or nothing for an agent with no metadata. */
export function metaWords(
	meta: Readonly<Record<string, string>>,
): string | undefined {
	const pairs = pairsOf(meta);
	return pairs.length === 0 ? undefined : pairsWords(pairs);
}

/**
 * `agent show`'s model line: the model, and where it came from — said
 * only as far as it is known. A start that chose one (`--model`) is
 * recorded (`chosenModel`); any other model was put on its command line
 * by its profile, by `[agents.<cli>]`'s default or by the session it
 * resumes, which its arguments cannot tell apart once the profile changed.
 */
function modelLine(
	model: string | null,
	chosen: string | null,
	profile: string | null,
): string {
	if (model === null)
		return `CLI 自身の既定 (引数で指定なし。いまのプロファイルの値: ${String(profile)})`;
	if (chosen === model)
		return `${model} (開始時に --model で、プロファイルの ${profile ?? "なし"} に代えて選んだもの)`;
	if (model === profile) return `${model} (プロファイルのもの)`;
	return `${model} (開始時の指定: 当時のプロファイル、DevHub の既定 (${SETTINGS_FILE_NAME} の [agents]) か再開したセッションのもの。いまのプロファイルは ${profile ?? "なし"}、--model の指定なし)`;
}

/** How long a status has stood since `since`: `for 5m`. */
export function statusFor(since: string, now: number): string {
	return `for ${timeLength(now - Date.parse(since), { language: "en" })}`;
}

/** `agent show`, as lines of text. */
export function statusLines(state: TellAgentStatus, now: number): string[] {
	const since =
		state.statusSince === null
			? ""
			: ` ${statusFor(state.statusSince, now)} (since ${dateTime(Date.parse(state.statusSince))})`;
	const cache = state.promptCache;
	return [
		`${nameAndId(state.name, state.id)}  ${state.kind}/${state.presentation}, profile ${state.profile}, in ${state.workspace.name} (${state.workspace.root})`,
		`status    ${state.status}${since}${state.turn === null ? "" : `, turn ${state.turn}`}${state.control === "running" ? "" : `, ${state.control}`}${state.asleep ? ", asleep" : ""}`,
		...(state.model === null && state.profileModel === null
			? []
			: [
					`model     ${modelLine(state.model, state.chosenModel, state.profileModel)}`,
				]),
		...(state.managed ? ["managed   yes: Orchestrator の管理下"] : []),
		...(state.invariant === null || state.invariant.needsAction === null
			? []
			: [`needs     action: ${state.invariant.needsAction}`]),
		...(Object.keys(state.meta).length === 0
			? []
			: [`meta      ${metaWords(state.meta) ?? ""}`]),
		`activity  ${state.activity ?? "-"}${state.lastActivityAt === null ? "" : ` (最後の変化は ${agoWords(now - Date.parse(state.lastActivityAt))})`}`,
		...(state.requests === null
			? []
			: [
					`requests  ${
						state.requests.open.length === 0
							? "none"
							: state.requests.open
									.map((request) =>
										request.answerable
											? requestName(request)
											: `${requestName(request)} (${ANSWERED_IN_DEVHUB})`,
									)
									.join(", ")
					}`,
				]),
		...(state.unread === null
			? []
			: [
					`unread    まだ読んでいない項目 ${String(state.unread.entries)} 件。cursor ${state.unread.cursor ?? "-"}${state.unread.since === null ? "" : `, --since ${state.unread.since}`}`,
				]),
		...(state.context === null
			? []
			: [
					`context   ${String(state.context.tokens)}${state.context.window === null ? "" : ` / ${String(state.context.window)}`} tokens${state.context.percent === null ? "" : ` (${String(state.context.percent)}%)`}`,
				]),
		...(cache === null
			? []
			: [
					`cache     ${cache.cold === null ? "キャッシュした前置きなし" : cache.cold ? "cold" : `${cache.expiresAt === null ? "-" : dateTime(Date.parse(cache.expiresAt))} まで warm`} (TTL ${String(cache.ttlSeconds)}s)${cache.hitRatio === null ? "" : `、ヒット ${formatRate(cache.hitRatio)}`}、ミス ${String(cache.misses)} 回${cache.autoCompactAt === null ? "" : `、${dateTime(Date.parse(cache.autoCompactAt))} に圧縮`}`,
				]),
		...(state.failure === null ? [] : [`failure   ${state.failure}`]),
		...(state.task === null ? [] : [`task      ${taskLine(state.task)}`]),
	];
}

/**
 * A pair somebody gives an Agent or a session, checked where its key is one
 * DevHub reads: `parent` is DevHub's own record of who started the Agent,
 * never given; `issue`, which `issue assign` writes, is the URL of the Issue
 * or pull request the agent was started on.
 */
export function checkGivenMeta(
	key: string | undefined,
	value: string | undefined,
): void {
	if (key === PARENT_KEY)
		throw new Refusal(
			`${PARENT_KEY} は${PARENT_IS}ものです (${LEADERS_PARENT})。${PARENT_KEY}=${value ?? ""} を外してやり直してください (ほかのメタデータはそのままでかまいません)。`,
		);
	if (key !== ISSUE_LINK_KEY) return;
	// The whole address and nothing after it: it is kept as it is given.
	const given = value?.trim().replace(/\/$/u, "") ?? "";
	const item = parseGitHubItemUrl(given);
	if (item === undefined || gitHubItemUrl(item) !== given)
		throw new Refusal(
			`${ISSUE_LINK_KEY}= にはエージェントを始めた項目の URL を、issue assign が書くとおりに渡してください (${ITEM_URL_FORMS})。${JSON.stringify(value ?? "")} は使えません。まだ Issue のない作業はリンクのないタスクにしてください (task new、agent new --task)。`,
		);
}

/** `agent show`'s `invariant`, off the service's last reading. */
export function invariantOf(
	agent: AgentInTasks | undefined,
): TellAgentStatus["invariant"] {
	if (agent === undefined) return null;
	const { needs, task } = agent;
	return {
		settled: needs === undefined,
		needsAction: needs === undefined ? null : STATE_KINDS[needs.type],
		task: task ?? null,
	};
}

/**
 * An open row whose conversation cannot go on as it is: a failure stands on
 * it (its CLI exited, its host or journal was lost), or its close did not
 * finish. Resuming its session tears it down first (`resumeTaskAgent`); a row
 * that is well is never touched.
 */
function brokenRow(agent: Agent): boolean {
	return agent.failure !== undefined || agent.close.kind === "failed";
}

/** Whether `holder`, the row that has a conversation, is there and did not break: the conversation is under way in it. */
export function runsWell(holder: Agent | undefined): holder is Agent {
	return holder !== undefined && !brokenRow(holder);
}

/** `、モデル opus`, put after an agent's profile; empty: the CLI's own default. */
export const onModel = (model: string | undefined): string =>
	model === undefined ? "" : `、モデル ${model}`;

/**
 * Which of a task's agents `%T` named (its member), and how to name
 * another, as the first lines of a reply; empty when it named one itself.
 */
export function pickedWords(
	pick: TaskAgentPick | undefined,
	verb: "を再開" | "は開いている",
): string {
	if (pick === undefined) return "";
	const agent = pick.agent;
	const head = `${agentMark(agent.agentId, agent.name)} ${verb}: ${TASK_MEMBER}。`;
	if (pick.others.length === 0) return `${head}\n`;
	return `${head}タスクの前のエージェント (指定するなら id で): ${pick.others.map((one) => agentMark(one.agentId, one.name)).join(", ")} (agent resume <id> か agent send <id> --text "…")。\n`;
}

/**
 * Why the orchestrator's side does not start an agent for the person: an
 * agent it starts, resumes or manages is the orchestrator's, shown under the
 * Orchestrator row and nowhere else in the Sidebar; one the person started
 * is theirs.
 */
export const UNMANAGED_IS_THE_PERSONS =
	"リーダーの側が始めたり残したりするエージェントは Orchestrator のもの (Orchestrator 行の下に出る) です。マスター自身のものを始めるのはマスターだけなので、--managed を付けてください";

/** What a switch of profile did with the conversation, in the answer's words. */
export function switchedConversation(
	conversation: TellSwitchedProfile["conversation"],
): string {
	switch (conversation) {
		case "carried":
			return "。同じ会話を新しいプロファイルで続けている";
		case "none":
			return "。まだ会話がなかったので、新しい会話として始まった";
		case "acp":
			return "。会話は ACP の session/resume で引き継ぐ。CLI がそれに対応していなければ引き継げず、新しい会話として始まり、会話の中にそう出る";
		case "unfollowed":
			return "。自分で指定したコマンドには引き継ぐ会話がないので、続きからではなく始めから動いている";
	}
}

/** That a session is an open Agent's, to whoever asked for a second one on it (`AskedAgents.ask`). */
export function sessionHeldWords(
	session: SessionId,
	holder: Pick<Agent, "id" | "name">,
): string {
	return `セッション ${session} はエージェント ${nameAndId(holder.name, holder.id)} が開いているので、もう 1 つは始めませんでした。話しかけるには ${sendLine(holder.id)} を使ってください。`;
}

/** Whether what an Agent or a session is marked with has every one of `pairs`. */
export const carriesMeta = (
	marked: Readonly<Record<string, string>> | undefined,
	pairs: readonly AgentMetaPair[],
): boolean => pairs.every(({ key, value }) => marked?.[key] === value);

/** A pair as it is typed. */
export const pairWord = ({ key, value }: AgentMetaPair): string =>
	`${key}=${value}`;

/** `pairs` as they are typed. */
export const pairsWords = (pairs: readonly AgentMetaPair[]): string =>
	pairs.map(pairWord).join(" ");

/** The Issues and pull requests `--meta` links the Agent to (`ISSUE_LINK_KEY`). */
export const issueLinksIn = (
	pairs: readonly AgentMetaPair[] = [],
): readonly string[] =>
	pairs.filter(({ key }) => key === ISSUE_LINK_KEY).map(({ value }) => value);

/** After an Agent's status: how many of its requests wait for an answer; nothing for none. */
export function openRequestsNote(requests: number): string {
	return requests > 0 ? ` (開いている依頼 ${String(requests)} 件)` : "";
}
