/**
 * An Agent in an answer.
 */

import type { SessionId } from "../../../../model/ids.js";
import type { Agent } from "../../../../model/agent.js";
import type { AgentPresentation } from "../../../../model/agentProfile.js";
import type {
	AgentStatus,
	UnreadReason,
} from "../../../../model/agentStatus.js";
import { timeLength } from "../../../../model/amounts.js";
import type { PromptCache } from "../../../../model/usage.js";
import { claudeModel } from "../../../../model/agentModel.js";
import { agentFailureSummary } from "../../../../model/agentFailureWords.js";
import type { TaskId } from "../../../../model/orchestrationIds.js";
import { parseGitHubItemUrl, gitHubItemUrl } from "../../../../model/github.js";
import type { TaskState } from "../../../../model/taskState.js";
import { PARENT_KEY } from "../../../../model/ownSessions.js";
import { taskLine } from "./task.js";
import { agoWords, dateTime } from "../../../../model/clockTime.js";
import { PRIMARY_MEMBER } from "../../../../model/primaryMember.js";
import type { NeedsActionKind } from "../../../../model/condition.js";
import { STATE_KINDS } from "../../../orchestrator/events.js";
import type { TaskAgentPick } from "../../../../model/taskAgents.js";
import type { TellPorts } from "../ports.js";
import { type TellSwitchedProfile } from "../../../shell/agentProfiles.js";
import {
	ISSUE_LINK_KEY,
	type AgentInTasks,
} from "../../../orchestrator/invariant.js";
import { Refusal } from "../../../../model/refusal.js";
import { unfollowedRefusal } from "../../../../model/turns.js";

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

function controlOf({ close, launch }: Agent): TellAgentControl {
	if (close.kind === "running") return "closing";
	if (close.kind === "failed") return "close-failed";
	if (launch === undefined) return "running";
	return launch.kind === "failed" ? "launch-failed" : "launching";
}

/** The refusal an Agent's pane is still showing, as `--tell` says it: why it exited or broke. */
export function shownAgentFailure({
	failure,
}: Agent): { readonly code: string; readonly detail: string } | undefined {
	return failure === undefined
		? undefined
		: {
				code: failure.code,
				detail: failure.reason?.message ?? agentFailureSummary(failure.code),
			};
}

/**
 * An Agent's own part of its row in `agent list --json`: its keys are what
 * a caller reads, whatever the Agent's fields are called.
 */
export interface TellAgentRow {
	readonly id: string;
	readonly name: string;
	readonly workspaceId: string;
	readonly profileId: string;
	/** `claude`, `codex`, or the profile's other kind. */
	readonly kind: string;
	readonly presentation: AgentPresentation;
	/** working, background, waiting, idle, error, unknown. */
	readonly status: AgentStatus;
	readonly unread: UnreadReason | undefined;
	readonly activity: string | undefined;
	/** Its idle CLI is stopped to free memory (`ConversationReading.asleep`). */
	readonly asleep?: true;
	readonly controlState: TellAgentControl;
	readonly failure: ReturnType<typeof shownAgentFailure>;
	/** Its prompt cache, for a GUI Claude Agent that has reported one. */
	readonly promptCache: PromptCache | undefined;
	/** Its own key/value pairs (`model/agentMeta.ts`). */
	readonly meta: Readonly<Record<string, string>>;
	/** Under the orchestrator's management (`Agent.managed`). */
	readonly managed: boolean;
	/** The model it runs on (`claudeModel`); absent: its arguments name none, and the CLI picks. */
	readonly model?: string;
	/**
	 * The model its start chose (`--model`, `AgentProfile.chosenModel`);
	 * absent: none was, and `model` is its profile's, `[agents.<cli>]`'s
	 * default or a resumed session's.
	 */
	readonly chosenModel?: string;
	/** Its profile's own `--model`, as configured now; absent: none. */
	readonly profileModel?: string;
}

export function agentRow(
	ports: Pick<TellPorts, "drawn" | "profileModel">,
	agent: Agent,
): TellAgentRow {
	const { profile, reading } = agent;
	const { status, unread } = ports.drawn(agent);
	const model = claudeModel(profile);
	const own = ports.profileModel(profile.id);
	return {
		id: agent.id,
		name: agent.name,
		workspaceId: agent.workspaceId,
		profileId: profile.id,
		kind: profile.kind,
		presentation: agent.presentation,
		status,
		unread,
		activity: reading.activity,
		...(reading.asleep === true ? { asleep: true } : {}),
		controlState: controlOf(agent),
		failure: shownAgentFailure(agent),
		promptCache: reading.promptCache,
		meta: agent.meta,
		managed: agent.managed,
		...(model === undefined ? {} : { model }),
		...(profile.chosenModel === undefined
			? {}
			: { chosenModel: profile.chosenModel }),
		...(own === undefined ? {} : { profileModel: own }),
	};
}

/**
 * One Agent as `agent show --json` writes it, and `agent list --json` as each
 * row's `state`. A stable shape: every key is always there, `null` where
 * there is nothing to say (a terminal Agent has no transcript; a CLI that
 * reports no context has none).
 */
export interface TellAgentStatus {
	readonly agentId: string;
	readonly name: string;
	readonly kind: string;
	readonly profile: string;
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
	readonly workspace: {
		readonly id: string;
		readonly name: string;
		readonly root: string;
	};
	/** working, background, waiting, idle, error, unknown. */
	readonly status: string;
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
		readonly open: readonly {
			readonly id: string;
			readonly kind: string;
			readonly answerable: boolean;
			readonly text: string;
		}[];
	} | null;
	/** Output entries after what the caller last read, and where to read from. */
	readonly unread: {
		readonly entries: number;
		/** Pass to `agent read --since`; null: read with --last. */
		readonly since: string | null;
		readonly cursor: string | null;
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
	readonly task: {
		readonly id: TaskId;
		readonly title: string;
		readonly state: TaskState;
	} | null;
}

/** One `wait --any` answer, as a line: who, why, and how to read it. */
export function newsLine(news: {
	readonly agentId: string;
	readonly name: string;
	readonly status: string;
	readonly reasons: readonly string[];
	readonly unread: number;
	readonly since: string | null;
	readonly cursor: string | null;
	readonly requests: readonly {
		readonly id: string;
		readonly kind: string;
		readonly answerable: boolean;
	}[];
	readonly failure: string | null;
}): string {
	const why = [
		news.reasons.includes("output")
			? `新しい項目 ${String(news.unread)} 件、番が終了`
			: undefined,
		...news.requests.map((request) =>
			request.answerable
				? `質問 ${request.id}`
				: `${request.kind === "tool" || request.kind === "command" || request.kind === "file-change" ? "許可の確認" : request.kind} ${request.id} (DevHub で答えるものです。マスターに伝えてください)`,
		),
		news.failure === null ? undefined : `失敗: ${news.failure}`,
	].filter((part) => part !== undefined);
	return `${news.name} (${news.agentId}) は ${news.status}: ${why.join("; ")}。cursor ${news.cursor ?? "-"}。読むには: devhub --tell agent read ${news.agentId} ${news.since === null ? "--last 20" : `--since ${news.since}`}`;
}

/** The meta key on a started agent naming who started it, and in what context. */
export const STARTED_BY_KEY = "started-by";

/** `role=reviewer parent=ab12`, or nothing for an agent with no metadata. */
export function metaWords(
	meta: Readonly<Record<string, string>>,
): string | undefined {
	const entries = Object.entries(meta);
	return entries.length === 0
		? undefined
		: entries.map(([key, value]) => `${key}=${value}`).join(" ");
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
	return `${model} (開始時の指定: 当時のプロファイル、DevHub の既定 (settings.toml の [agents]) か再開したセッションのもの。いまのプロファイルは ${profile ?? "なし"}、--model の指定なし)`;
}

/** `agent show`, as lines of text. */
export function statusLines(state: TellAgentStatus, now: number): string[] {
	const since =
		state.statusSince === null
			? ""
			: ` for ${timeLength(now - Date.parse(state.statusSince), { language: "en" })} (since ${dateTime(Date.parse(state.statusSince))})`;
	const cache = state.promptCache;
	return [
		`${state.name} (${state.agentId})  ${state.kind}/${state.presentation}, profile ${state.profile}, in ${state.workspace.name} (${state.workspace.root})`,
		`status    ${state.status}${since}${state.turn === null ? "" : `, turn ${state.turn}`}${state.control === "running" ? "" : `, ${state.control}`}${state.asleep ? ", asleep" : ""}`,
		...(state.model === null && state.profileModel === null
			? []
			: [
					`model     ${modelLine(state.model, state.chosenModel, state.profileModel)}`,
				]),
		...(state.managed ? ["managed   yes: Orchestrator の管理下"] : []),
		...(state.invariant === null
			? []
			: [
					...(state.invariant.needsAction === null
						? []
						: [`needs     action: ${state.invariant.needsAction}`]),
				]),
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
											? `質問 ${request.id}`
											: `${request.kind} ${request.id} (DevHub で答えるもの)`,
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
					`cache     ${cache.cold === null ? "キャッシュした前置きなし" : cache.cold ? "cold" : `${cache.expiresAt === null ? "-" : dateTime(Date.parse(cache.expiresAt))} まで warm`} (TTL ${String(cache.ttlSeconds)}s)${cache.hitRatio === null ? "" : `、ヒット ${String(Math.round(cache.hitRatio * 100))}%`}、ミス ${String(cache.misses)} 回${cache.autoCompactAt === null ? "" : `、${dateTime(Date.parse(cache.autoCompactAt))} に圧縮`}`,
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
			`${PARENT_KEY} は、エージェントを始めたエージェントの id として DevHub が自分で付けます (リーダーの側が始めたものにはメインリーダーの id)。${PARENT_KEY}=${value ?? ""} を外してやり直してください (ほかのメタデータはそのままでかまいません)。`,
		);
	if (key !== ISSUE_LINK_KEY) return;
	// The whole address and nothing after it: it is kept as it is given.
	const given = value?.trim().replace(/\/$/u, "") ?? "";
	const item = parseGitHubItemUrl(given);
	if (item === undefined || gitHubItemUrl(item) !== given)
		throw new Refusal(
			`${ISSUE_LINK_KEY}= にはエージェントを始めた項目の URL を、issue assign が書くとおりに渡してください (https://github.com/OWNER/REPO/issues/N か …/pull/N)。${JSON.stringify(value ?? "")} は使えません。まだ Issue のない作業はリンクのないタスクにしてください (task new、agent new --task)。`,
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
export function brokenRow(agent: Agent): boolean {
	return agent.failure !== undefined || agent.close.kind === "failed";
}

/**
 * Which of a task's agents `%T` named (its primary), and how to name
 * another, as the first lines of a reply; empty when it named one itself.
 */
export function pickedWords(
	pick: TaskAgentPick | undefined,
	verb: "を再開" | "は開いている",
): string {
	if (pick === undefined) return "";
	const agent = pick.agent;
	const head = `agent=${agent.agentId.slice(0, 8)} (${agent.name}) ${verb}: ${PRIMARY_MEMBER}。`;
	if (pick.others.length === 0) return `${head}\n`;
	return `${head}タスクのほかのエージェント (指定するなら id で): ${pick.others.map((one) => `agent=${one.agentId.slice(0, 8)} (${one.name})`).join(", ")} (agent resume <id> か agent send <id> --text "…")。\n`;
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
	holder: { readonly id: string; readonly name: string },
): string {
	return `セッション ${session} はエージェント ${holder.name} (${holder.id}) が開いているので、もう 1 つは始めませんでした。話しかけるには devhub --tell agent send ${holder.id} --text "…" を使ってください。`;
}

/** An Agent started from the leader's side has the name the leader gives it. */
export const NAME_FROM_LEADER =
	"リーダーの側からは --name <name> を付けてください: エージェントの名前で、あなたが決めます (DevHub は決めません)";
