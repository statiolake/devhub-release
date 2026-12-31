import type { RunsOn } from "../../../../model/agentModel.js";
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
	AgentProfileId,
	SessionId,
	TaskId,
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
import {
	parseGitHubItemUrl,
	gitHubItemUrl,
	ITEM_URL_FORMS,
} from "../../../../model/github.js";
import { isOneOf } from "../../../../model/oneOf.js";
import {
	DEVHUBS_META_KEYS,
	OWN_SESSION_KEY,
	PARENT_KEY,
	PARENT_IS,
} from "../../../../model/ownSessions.js";
import { requestOpen, type RequestView } from "./request.js";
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

export const nowManaged = (one: Pick<Agent | TellWorkspace, "name" | "id">) =>
	`${nameAndId(one.name, one.id)} を Orchestrator の管理下に置きました。`;

export const sendLine = (id: string) =>
	`devhub --tell agent send ${id} --text "…"`;

export const PROMPT_WHEN_READY = "準備ができたらプロンプトを伝えます";

/**
 * `unfollowedRefusal` to whoever ran a command, an Agent among them, which has
 * the person to ask.
 */
export function unfollowedTold(what: string): string {
	return `${unfollowedRefusal(what)}エージェントは、マスターに会話で頼んでください (devhub --tell term … はエージェントのペーンには使えません)。`;
}

/**
 * Whether an Agent runs. `close-failed`: its close did not finish;
 * `launch-failed`: it never started (`failure` says why).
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

/** Why it exited or broke, as its pane still shows it. */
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
 * row. Every key is always there, `null` where there is nothing to say (a
 * terminal Agent has no transcript; a CLI that reports no context has none).
 */
export interface TellAgentStatus {
	readonly id: AgentId;
	readonly name: string;
	readonly kind: AgentProfileKind;
	readonly profile: AgentProfileId;
	readonly presentation: AgentPresentation;
	readonly meta: Readonly<Record<string, string>>;
	readonly managed: boolean;
	readonly asleep: boolean;
	/** Null: its arguments name none. */
	readonly model: string | null;
	readonly chosenModel: string | null;
	readonly profileModel: string | null;
	readonly effort: string | null;
	readonly chosenEffort: string | null;
	readonly profileEffort: string | null;
	/**
	 * Null while no orchestrator service reads it. Its whole state is `status`'s
	 * to say.
	 */
	readonly invariant: {
		readonly settled: boolean;
		readonly needsAction: NeedsActionKind | null;
		readonly task: TaskId | null;
	} | null;
	readonly workspace: Pick<TellWorkspace, "id" | "name" | "root">;
	readonly status: AgentStatus;
	/**
	 * Why its row is marked unread, which is not what the caller has not read
	 * (`unread`).
	 */
	readonly unreadReason: AgentStatus | null;
	readonly statusSince: string | null;
	/** When its status or its activity last changed, as DevHub saw it. */
	readonly lastActivityAt: string | null;
	readonly activity: string | null;
	/** `TellConversation.turn`. */
	readonly turn: string | null;
	readonly control: TellAgentControl;
	readonly failure: string | null;
	readonly requests: {
		readonly questions: number;
		readonly permissions: number;
		readonly open: readonly Pick<
			RequestView,
			"id" | "kind" | "answerable" | "text"
		>[];
	} | null;
	/** Output after what the caller last read. */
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
	readonly task: StatusTaskRef | null;
}

/** What `agent wait --any` answers of one Agent. */
export interface AgentNews {
	readonly agentId: AgentId;
	readonly name: string;
	readonly status: AgentStatus;
	/** `TellConversation.turn`; null: no conversation to read. */
	readonly turn: ReturnType<TellConversation["turn"]> | null;
	readonly reasons: readonly ("output" | "request" | "failure")[];
	readonly unread: number;
	readonly since: string | null;
	readonly cursor: EntryId | null;
	readonly requests: readonly Pick<RequestView, "id" | "kind" | "answerable">[];
	readonly failure: string | null;
}

export function newsLine(news: AgentNews): string {
	const why = [
		news.reasons.includes("output")
			? `新しい項目 ${String(news.unread)} 件、番が終了`
			: undefined,
		...news.requests.map((request) =>
			requestOpen(request, "です。マスターに伝えてください"),
		),
		news.failure === null ? undefined : `失敗: ${news.failure}`,
	].filter((part) => part !== undefined);
	return `${nameAndId(news.name, news.agentId)} は ${news.status}: ${why.join("; ")}。cursor ${news.cursor ?? "-"}。読むには: devhub --tell agent read ${news.agentId} ${news.since === null ? `--last ${String(DEFAULT_READ_LAST)}` : `--since ${news.since}`}`;
}

/** On a started Agent: who started it, and in what context. */
export const STARTED_BY_KEY = "started-by";

/** `role=reviewer parent=ab12`. */
export function metaWords(
	meta: Readonly<Record<string, string>>,
): string | undefined {
	const pairs = pairsOf(meta);
	return pairs.length === 0 ? undefined : pairsWords(pairs);
}

/**
 * Where the model or the effort came from, as far as it is known: the arguments
 * cannot tell a profile's from `[agents.<cli>]`'s default or a resumed session's
 * once the profile changed.
 */
function runsOnLine(
	which: keyof RunsOn,
	now: string | null,
	chosen: string | null,
	profile: string | null,
): string {
	if (now === null)
		return `セッションのもの (開始時の指定なし。いまのプロファイルの値: ${profile ?? "なし"})`;
	if (chosen === now)
		return `${now} (開始時に --${which} で、プロファイルの ${profile ?? "なし"} に代えて選んだもの)`;
	if (now === profile) return `${now} (プロファイルのもの)`;
	return `${now} (開始時の指定: 当時のプロファイル、DevHub の既定 (${SETTINGS_FILE_NAME} の [agents]) か再開したセッションのもの。いまのプロファイルは ${profile ?? "なし"}、--${which} の指定なし)`;
}

export function statusFor(since: string, now: number): string {
	return `for ${timeLength(now - Date.parse(since), { language: "en" })}`;
}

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
					`model     ${runsOnLine("model", state.model, state.chosenModel, state.profileModel)}`,
				]),
		...(state.effort === null && state.profileEffort === null
			? []
			: [
					`effort    ${runsOnLine("effort", state.effort, state.chosenEffort, state.profileEffort)}`,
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
									.map((request) => requestOpen(request))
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

/** What each of DevHub's own pairs is, and what to do instead of writing it. */
const DEVHUBS_META: Readonly<
	Record<
		(typeof DEVHUBS_META_KEYS)[number],
		{
			readonly is: string;
			readonly given: string;
			/** `resumed`: `agent resume`'s words for the one it is taken off. */
			readonly unset: (resumed: string) => string;
		}
	>
> = {
	[PARENT_KEY]: {
		is: `${PARENT_IS}ものです (リーダーの側が始めたものにはメインリーダーの id)`,
		given: " (ほかのメタデータはそのままでかまいません)。",
		unset: () => "",
	},
	[OWN_SESSION_KEY]: {
		is: " DevHub が自分のために始めたセッションの印で、DevHub だけが付けるものです",
		given:
			"。自分の印には別のキーを使ってください (role=… など。ほかのメタデータはそのままでかまいません)。",
		unset: (resumed) =>
			`そのセッションを自分の行のあるエージェントとして続けたいなら、閉じたあとに devhub --tell agent resume ${resumed} で開いてください (この印は付きません)。`,
	},
};

/**
 * A pair somebody gives an Agent or a session, or (`value` undefined) takes off
 * one, checked where its key is one DevHub reads. Every way in for a pair that
 * is not DevHub's own asks here first. `resumed` is what `agent resume` takes
 * for the one the pair is of; one only being started has none.
 */
export function checkGivenMeta(
	key: string,
	value: string | undefined,
	resumed = "<id>",
): void {
	if (isOneOf(DEVHUBS_META_KEYS, key)) {
		const { is, given, unset } = DEVHUBS_META[key];
		throw new Refusal(
			value === undefined
				? `${key} は${is}。だれのエージェントかを DevHub がこれで決めるので、マスターにもエージェントにも外せません。何も変えていません。やり直さず、付いたままで進めてください。${unset(resumed)}`
				: `${key} は${is}。${key}=${value} を外してやり直してください${given}`,
		);
	}
	if (value === undefined) return;
	if (key !== ISSUE_LINK_KEY) return;
	// The whole address and nothing after it: it is kept as it is given.
	const given = value.trim().replace(/\/$/u, "");
	const item = parseGitHubItemUrl(given);
	if (item === undefined || gitHubItemUrl(item) !== given)
		throw new Refusal(
			`${ISSUE_LINK_KEY}= にはエージェントを始めた項目の URL を、issue assign が書くとおりに渡してください (${ITEM_URL_FORMS})。${JSON.stringify(value)} は使えません。まだ Issue のない作業はリンクのないタスクにしてください (task new、agent new --task)。`,
		);
}

export function invariantOf(
	agent: AgentInTasks | undefined,
): TellAgentStatus["invariant"] {
	if (agent === undefined) return null;
	const { needs, taskId: task } = agent;
	return {
		settled: needs === undefined,
		needsAction: needs === undefined ? null : STATE_KINDS[needs.type],
		task: task ?? null,
	};
}

/**
 * An open row whose conversation cannot go on as it is. Resuming its session
 * tears the row down first (`resumeTaskAgent`); a row that is well is never
 * touched.
 */
function brokenRow(agent: Agent): boolean {
	return agent.failure !== undefined || agent.close.kind === "failed";
}

/** Whether the conversation `holder` has is under way in it. */
export function runsWell(holder: Agent | undefined): holder is Agent {
	return holder !== undefined && !brokenRow(holder);
}

/** Put after an agent's profile; empty for the CLI's own default. */
export const runsOnWords = ({ model, effort }: RunsOn): string =>
	`${model === undefined ? "" : `、モデル ${model}`}${effort === undefined ? "" : `、effort ${effort}`}`;

/** In the middle of a sentence; empty for neither. */
export const runsOnSaid = ({ model, effort }: RunsOn): string =>
	[
		...(model === undefined ? [] : [`モデル ${model} `]),
		...(effort === undefined ? [] : [` effort ${effort} `]),
	].join("と");

/** What was not carried over, as an answer's JSON has it; nothing for neither. */
export const droppedData = (dropped: RunsOn): { readonly dropped?: RunsOn } =>
	Object.keys(dropped).length === 0 ? {} : { dropped };

/**
 * Which agent `%T` named (the task's member) and which others the task has,
 * heading a reply.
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

export const UNMANAGED_IS_THE_PERSONS =
	"リーダーの側が始めたり残したりするエージェントは Orchestrator のもの (Orchestrator 行の下に出る) です。マスター自身のものを始めるのはマスターだけなので、--managed を付けてください";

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

export function sessionHeldWords(
	sessionId: SessionId,
	holder: Pick<Agent, "id" | "name">,
): string {
	return `セッション ${sessionId} はエージェント ${nameAndId(holder.name, holder.id)} が開いているので、もう 1 つは始めませんでした。話しかけるには ${sendLine(holder.id)} を使ってください。`;
}

export const carriesMeta = (
	marked: Readonly<Record<string, string>> | undefined,
	pairs: readonly AgentMetaPair[],
): boolean => pairs.every(({ key, value }) => marked?.[key] === value);

export const pairWord = ({ key, value }: AgentMetaPair): string =>
	`${key}=${value}`;

export const pairsWords = (pairs: readonly AgentMetaPair[]): string =>
	pairs.map(pairWord).join(" ");

export const issueLinksIn = (
	pairs: readonly AgentMetaPair[] = [],
): readonly string[] =>
	pairs.filter(({ key }) => key === ISSUE_LINK_KEY).map(({ value }) => value);

export function openRequestsNote(requests: number): string {
	return requests > 0 ? ` (開いている依頼 ${String(requests)} 件)` : "";
}
