/**
 * Which of its two backends each Claude GUI Agent runs on, the subscription or
 * the API key, and the restarts that move it (`[claude] api_switch`;
 * `docs/claude-billing.md`).
 */

import {
	CLAUDE_KEY_VARIABLES,
	GO_ON_BY_API_LABEL,
	WAIT_FOR_RESET_LABEL,
	UNTIL_THE_RESET,
	KEY_REGISTERED,
	type KeyState,
	type KeyRemedy,
	type ApiAsk,
} from "../../model/apiKey.js";
import type { AgentOnProfile } from "./claudeAccounts.js";
import type { KeyLeft } from "./apiKeyPool.js";
import type { SecretRef } from "../../model/secretRef.js";
import { TRANSCRIPTS_BACK_MS } from "../tokenUsage/tokenUsageService.js";
import { type PaidRoute, paidRouteOf } from "../../model/purposeUsability.js";
import {
	limitHolding,
	creditStopOf,
	limitStopOf,
} from "../../model/agentReading.js";
import type { EntryId } from "../../model/conversation.js";
import type { AgentWire } from "../../ipc/appShell.js";
import { apiBar, apiLeave, type ApiFacts } from "./apiBar.js";
import {
	type AgentId,
	type AgentProfileId,
	type SessionId,
	readId,
} from "../../model/ids.js";
import { type MachineId, isThisMachine } from "../../model/machineId.js";
import type { KeptValue } from "../storage/keptFile.js";
import type { ClaudeConfig } from "../../model/configTables/claude.js";
import type { Agent } from "../../model/agent.js";
import type {
	AgentProfileKind,
	AgentProfile,
} from "../../model/agentProfile.js";
import {
	agentAtWork,
	agentTurnEnded,
	agentTurnDone,
} from "../../model/agentStatus.js";
import { limitOver } from "../../model/conversationReadings.js";
import { timeLength } from "../../model/amounts.js";
import { clockTime } from "../../model/clockTime.js";
import { failureText } from "../../model/failure.js";
import { isRecord } from "../../model/record.js";
import { JsonShapeRefused, type LeaveOut } from "../storage/jsonFile.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import {
	accountWindows,
	planWindowOf,
	type PlanWindow,
	USED_UP_PERCENT,
	usedUpTo,
	type UsageWindow,
	type SeenUsageWindow,
	planWindowName,
} from "../../model/usage.js";
import type { UsedTokens } from "../../model/tokenRequest.js";
import type { Runs } from "./conversation/conversation.js";
import type { ConversationFacts } from "./conversation/reading.js";
import type { RestartOptions } from "./conversation/handle.js";
import { describeSource, keyRemedy, type KeyProbe } from "./apiKeySource.js";
import type { ApiAllowance } from "./apiSpend.js";
import {
	RecordRefused,
	type AgentRecordStore,
	type AgentRecordsKind,
} from "./conversation/agentRecords.js";
import { type ApiKeyStart } from "./conversation/claude/apiKeyStart.js";
import { DAY_MS } from "../../model/clock.js";
import type { ApiAnswer } from "../../ipc/conversation.js";
import {
	RESTART_SESSION_LABEL,
	RESTART_THE_SESSION,
} from "../../model/noticeWords.js";
import { hasWords } from "../../model/hasWords.js";

export { apiKeySource, describeSource } from "./apiKeySource.js";

/**
 * Whether DevHub decides what an Agent of `kind` is billed to: Claude's,
 * wherever it runs.
 */
export function billedByDevhub(kind: AgentProfileKind): boolean {
	return kind === "claude";
}

/**
 * Whether an Agent of `kind` on `machine` may move between the accounts
 * (`docs/multi-account.md`).
 */
export function accountsHere(
	kind: AgentProfileKind,
	machine: MachineId,
): boolean {
	return billedByDevhub(kind) && isThisMachine(machine);
}

/** An Agent on API billing, kept across a restart of DevHub (`claude-backend.json`). */
export interface ApiBillingRecord {
	/** When it was switched, epoch ms. */
	readonly since: number;
	/** When the subscription's window that put it there resets; undefined: not said. */
	readonly until: number | undefined;
	/**
	 * A limit stop put it there, not a window the usage reader read full: with a
	 * reset named, that reset alone ends it. Absent: a window, or a record kept
	 * from before.
	 */
	readonly stop?: true;
	/** The key its last start was given, by reference. */
	readonly key?: string;
	/** The turn end refused for want of credit that was acted on last. */
	readonly refused?: string;
}

/** What a switch to the API wants of the start it asks for: the rest of the record is the start's. */
type RunsOnNext =
	| {
			readonly kind: "api";
			/** Why its record will say it is there. */
			readonly wanted: Pick<ApiBillingRecord, "until" | "stop">;
	  }
	| { readonly kind: "cli" };

export const API_BILLING_RECORDS: AgentRecordsKind<ApiBillingRecord> = {
	id: readId<AgentId>,
	written: (id) => id,
	key: "api",
	called: "API に切り替えたエージェントの記録",
	lost: "API バックエンドにいる Claude エージェントが分からなくなったため、どれも自動では戻しません",
	decode: (value, agentId) => {
		const record = value as Partial<Record<keyof ApiBillingRecord, unknown>>;
		if (
			!isRecord(value) ||
			typeof record.since !== "number" ||
			!(record.until === undefined || typeof record.until === "number") ||
			!(record.stop === undefined || record.stop === true) ||
			!(record.key === undefined || typeof record.key === "string") ||
			!(record.refused === undefined || typeof record.refused === "string")
		)
			throw new RecordRefused(
				`the API billing of ${agentId} is not a time and a reset`,
			);
		return {
			since: record.since,
			until: record.until,
			...(record.stop === true ? { stop: true as const } : {}),
			...(record.key === undefined ? {} : { key: record.key }),
			...(record.refused === undefined ? {} : { refused: record.refused }),
		};
	},
};

/** What an Agent's launch was given, as far as its billing goes: names only. */
export type LaunchCredentials = Pick<
	AgentProfile,
	"kind" | "env" | "secretEnv"
>;

/**
 * The variable through which a Claude profile hands its CLI a key, if it does
 * (`docs/claude-billing.md`, "The API tag and notice").
 */
export function profileKeyVariable(
	launch: LaunchCredentials,
): string | undefined {
	if (launch.kind !== "claude") return undefined;
	return CLAUDE_KEY_VARIABLES.find(
		(name) => launch.secretEnv.has(name) || hasWords(launch.env.get(name)),
	);
}

/**
 * Why an Agent's session is billed to an API key, if it is
 * (`docs/claude-billing.md`, "The API tag and notice"). Undefined: the plan's
 * subscription pays.
 */
export function apiBillingOf(
	onSwitch: boolean,
	launch: LaunchCredentials | undefined,
): AgentWire["billingVia"] {
	if (onSwitch) return "api_switch";
	if (launch !== undefined && profileKeyVariable(launch) !== undefined)
		return "profile";
	return undefined;
}

/** What a Claude Agent's next turn is billed to. */
export type BillingChoice = "subscription" | PaidRoute;

export interface BillingFacts {
	/** A subscription window is read full now (or a stop named a reset still ahead). */
	readonly windowFull: boolean;
	/** `api_switch` is on, and the key it names is there. */
	readonly keyed: boolean;
	/** `api_before_extra_usage`. */
	readonly apiBeforeExtraUsage: boolean;
	/** The hard monthly limit allows the API now (`apiAllowance`). */
	readonly apiAllowed: boolean;
	/** The plan's extra usage is on with some left. */
	readonly extraUsageRemains: boolean;
}

/**
 * Whether the API may be used now: the one test both `billingChoice` and the
 * purposes' paid pass (`viaApi`, `purposeUsability.ts`) go by.
 */
export function apiUsable(
	facts: Pick<BillingFacts, "keyed" | "apiAllowed">,
): boolean {
	return facts.keyed && facts.apiAllowed;
}

/**
 * The order of `docs/claude-billing.md` ("The order") for one Claude Agent,
 * which has no other profile. A purpose's session goes by it across the
 * profiles of its chain (`paidRouteFrom`, `model/purposeUsability.ts`).
 */
export function billingChoice(facts: BillingFacts): BillingChoice {
	if (!facts.windowFull) return "subscription";
	const paid = paidRouteOf({ ...facts, viaApi: apiUsable(facts) });
	return paid ?? "subscription";
}

/** The percentage of `window` at which a Claude Agent switches to the API key. */
export function switchPercent(
	window: UsageWindow,
	weeklyPercent: number,
): number {
	return planWindowOf(window) === "weekly" ? weeklyPercent : USED_UP_PERCENT;
}

/** A window a subscription ran out of: when it resets, and which it is. */
export interface RanOut {
	readonly resetsAt: number;
	readonly which: PlanWindow;
}

/**
 * The windows read at or past their switch point now. One of a length DevHub
 * knows no rule for goes as the 5-hour one, which asks before the API is used.
 */
export function windowsAtSwitch(
	windows: readonly UsageWindow[],
	weeklyPercent: number,
	now: number,
): readonly RanOut[] {
	return accountWindows(windows).flatMap((window) =>
		usedUpTo(window, switchPercent(window, weeklyPercent), now) &&
		window.resetsAt !== undefined
			? [
					{
						resetsAt: window.resetsAt,
						which: planWindowOf(window) ?? "five-hour",
					},
				]
			: [],
	);
}

/** Whether every window reads below its switch point, read after `since`: the subscription is back. */
export function windowsBelowSwitch(
	windows: readonly SeenUsageWindow[],
	weeklyPercent: number,
	since: number,
): boolean {
	const account = accountWindows(windows);
	return (
		account.length > 0 &&
		account.every(
			(window) =>
				window.usedPercent !== undefined &&
				window.usedPercent < switchPercent(window, weeklyPercent) &&
				window.seenAt !== undefined &&
				window.seenAt > since,
		)
	);
}

/** What a 5-hour limit does (`api_switch_five_hour`). */
export type FiveHourMode = ClaudeConfig["api_switch_five_hour"];

/** How long after a switch that failed it is tried again. */
export const SWITCH_AGAIN_MS = 5 * 60_000;

/**
 * How long a message to an Agent that is to leave the API waits for the
 * background tasks it set going, which its start on the subscription stops.
 */
export const TASKS_WAIT_MS = 30 * 60_000;

/** Not asked about for this long, a wait for background tasks is over: the next is one of its own. */
const TASKS_WAIT_FORGOTTEN_MS = 60_000;

/** The key of the Agents stopped at a limit that named no reset. */
const UNKNOWN_RESET = -1;

/** The reset a key of `#asks` names; undefined: none was. */
const resetOf = (key: number): number | undefined =>
	key === UNKNOWN_RESET ? undefined : key;

/** What a round read of a Claude GUI Agent, which the model is told after. */
export interface ClaudeRound {
	readonly agent: Agent;
	/** The machine it runs on (`machineIdOf`): the key is placed there. */
	readonly machine: MachineId;
	/**
	 * Its conversation's: how it stands and what it stopped at, the CLI
	 * session it runs, and `unasked`, with which it is moved nowhere, as that
	 * would start it.
	 */
	readonly facts: Pick<
		ConversationFacts,
		"observation" | "sessionId" | "unasked"
	>;
}

/** A Claude session on a machine: where a period's requests are written. */
export interface PeriodSession {
	readonly machine: MachineId;
	readonly id: SessionId;
}

/**
 * A stretch of time one Agent ran on API billing, and the session it ran then,
 * by which its requests are billed (`docs/claude-billing.md`, "The hard monthly
 * limit"); open while `to` is undefined. One opened before a session was seen,
 * or kept from before periods carried one, has none.
 */
export interface ApiPeriod {
	readonly agentId: AgentId;
	readonly session?: PeriodSession;
	readonly from: number;
	readonly to?: number;
}

function ranAt(period: ApiPeriod, at: number): boolean {
	return period.from <= at && (period.to === undefined || at <= period.to);
}

function isOnSession(period: ApiPeriod, session: PeriodSession): boolean {
	return (
		period.session?.machine === session.machine &&
		period.session.id === session.id
	);
}

/** What an Agent the API may not go on with does. */
const WAIT_FOR_RESET = "エージェントはリセットを待ちます";

const COUNTED_LOW = "今月の API の支出は、実際より少なく数えることがあります";

/** `api-periods.json`. */
export const API_PERIODS = {
	empty: [],
	decode: (value: unknown, leaveOut: LeaveOut): readonly ApiPeriod[] => {
		if (!Array.isArray(value))
			throw new JsonShapeRefused("API の期間のリストではありません");
		return value.filter((each: unknown, index): each is ApiPeriod => {
			const reads = isApiPeriod(each);
			if (!reads)
				leaveOut(
					`${String(index + 1)} 番目の API の期間`,
					"it is not an Agent's id, a session and its times",
				);
			return reads;
		});
	},
	text: (value: readonly ApiPeriod[]) => JSON.stringify(value),
	lost: `API の期間は空から始めます。${COUNTED_LOW}`,
	lostSome: `${COUNTED_LOW}。`,
};

function isApiPeriod(value: unknown): value is ApiPeriod {
	if (!isRecord(value)) return false;
	const { agentId, session, from, to } = value;
	return (
		typeof agentId === "string" &&
		typeof from === "number" &&
		(to === undefined || typeof to === "number") &&
		(session === undefined ||
			(isRecord(session) &&
				typeof session["machine"] === "string" &&
				typeof session["id"] === "string"))
	);
}

/** How long the periods are kept: past the last a transcript is read of (`TRANSCRIPTS_BACK_MS`). */
export const PERIODS_KEPT_MS = TRANSCRIPTS_BACK_MS + 5 * DAY_MS;

export interface ClaudeBillingOptions {
	/** Where the periods on API are kept across a restart (`api-periods.json`); absent: in memory. */
	readonly periods?: KeptValue<readonly ApiPeriod[]>;
	/** The person's own (`[claude]`). */
	readonly settings: () => Pick<ApiFacts, "enabled" | "source"> &
		Pick<ClaudeConfig, "api_before_extra_usage" | "api_switch_five_hour">;
	/** Absent: it is there. The key is given only where it is. */
	readonly keyState?: KeyProbe["state"];
	readonly records: AgentRecordStore<ApiBillingRecord>;
	/** Restart the Agent's host on its session; the start asks what it is given (`givesKey`). */
	readonly restart: (
		agentId: AgentId,
		options?: RestartOptions,
	) => Promise<void>;
	/**
	 * The subscription an Agent of this profile runs on, by a name of its own: a
	 * window that is out says nothing of an Agent on another. Absent: there is
	 * one.
	 */
	readonly subscriptionOf?: (profileId: AgentProfileId) => string;
	/** Whether `subscription` is read as back since `since`. */
	readonly subscriptionBack: (since: number, subscription: string) => boolean;
	/** Whether extra usage of `subscription` remains, as the usage endpoint last said; absent: never. */
	readonly extraUsageRemains?: (subscription: string) => boolean;
	/** Whether the hard monthly limit allows the API now (`apiAllowance`); absent: it does. */
	readonly apiAllowance?: () => ApiAllowance;
	/**
	 * A turn of an Agent on the API was refused for want of credit on `key`, said
	 * once of each: whether another key is left.
	 */
	readonly creditRefused?: (
		agentId: AgentId,
		key: string | undefined,
	) => KeyLeft;
	readonly now: () => number;
	/** A line for the log: never the key. */
	readonly log: (line: string) => void;
	/** One notice for the person, per switch. */
	readonly notice: (text: string) => void;
	/**
	 * A key was wanted and none is registered at this reference: the person
	 * is told there, with the button that registers it (`SecretDesk`).
	 */
	readonly unregistered: (ref: string) => void;
	/**
	 * A key was wanted and could not be read: the person is told so, with the
	 * button that reads it once more (`AgentBilling.readKeyAgain`).
	 */
	readonly unread: (text: string) => void;
	/** The Agents on API changed: the rows and headers redraw. */
	readonly changed: () => void;
}

/**
 * What a process of DevHub's own that is asked beside a Claude Agent (a side
 * question's) runs on: what the Agent is on now, which it leaves as it is.
 */
export interface BesideAgent {
	/** The account's, over its profile's environment; undefined: nothing. */
	readonly env: Readonly<Record<string, string>> | undefined;
	/** The API key's; undefined: the subscription's. */
	readonly apiKey: ApiKeyStart | undefined;
	/** It ended, however it did. Never rejects. */
	readonly ended: (ran: AsideRan) => Promise<void>;
}

/** As a line of the log says when a limit is over; nothing where that is not known. */
export const untilWords = (at: number | undefined): string =>
	at === undefined ? "" : ` (until ${new Date(at).toISOString()})`;

/** What such a process came to, for what pays for it. */
export interface AsideRan {
	/** What it used; undefined: it did not say. */
	readonly used: Omit<UsedTokens, "at"> | undefined;
	/** The API refused it for want of credit. */
	readonly creditRefused: boolean;
}

const LIMIT_UNREAD = "月間の API 上限を確かめられませんでした";

export class ClaudeBilling {
	readonly #options: ClaudeBillingOptions;
	/** Agents being switched now, either way: one switch at a time each. */
	readonly #switching = new Set<AgentId>();
	/** When one whose switch failed may be switched again. */
	readonly #switchAgain = new Map<AgentId, number>();
	/**
	 * What the next start of an Agent's CLI is to run on, where that is not
	 * what it is on.
	 */
	readonly #next = new Map<AgentId, RunsOnNext>();
	/**
	 * Each Agent's `ApiBillingRecord.refused`, which outlives its record: that
	 * turn end stands until a turn runs, whatever its CLI is started on meanwhile,
	 * and says nothing of a key given after it.
	 */
	readonly #refused = new Map<AgentId, EntryId>();
	/** Agents on the API whose start, under way or failed, was not given the key. */
	readonly #leaving = new Set<AgentId>();
	/**
	 * Of each subscription (`subscriptionOf`): the last reset its weekly window
	 * named while it is out, and the 5-hour window's, while it is read full or
	 * an Agent stopped at it.
	 */
	readonly #full = new Map<
		string,
		Partial<Record<PlanWindow, number | undefined>>
	>();
	/** The Agents stopped at one 5-hour limit, asked about together, by its reset. */
	readonly #asks = new Map<number, Map<AgentId, Agent>>();
	/** The 5-hour limits answered 「待つ」 (or already switched), by reset: not asked again. */
	readonly #answered = new Set<number>();
	/** What the notice that a switch was wanted with no key said to do: not again until that changes. */
	#noKeyNoticed: string | undefined;
	/** The one notice that the monthly limit keeps Claude off the API is out: not again until it allows it. */
	#blockedNoticed = false;

	readonly #periods: KeptValue<readonly ApiPeriod[]>;
	/** The session each Agent was last seen running, by a round. */
	readonly #seen = new Map<AgentId, PeriodSession>();
	/** The Agents rounds have read. */
	readonly #agents = new Map<AgentId, Agent>();
	/** The Agents a message of which waits for their background tasks: since when, and when it was last asked about. */
	readonly #onTasks = new Map<
		AgentId,
		{ readonly since: number; readonly asked: number }
	>();

	constructor(options: ClaudeBillingOptions) {
		this.#options = options;
		this.#periods = options.periods ?? {
			value: [],
			changedAtOnce: () => undefined,
		};
	}

	/**
	 * Whether a request of `session` on `machine` at `at` was API-billed: some
	 * period ran on that session then. What a request read in a transcript is
	 * kept as.
	 */
	billedAt(machine: MachineId, sessionId: SessionId, at: number): boolean {
		return this.#periods.value.some(
			(period) =>
				isOnSession(period, { machine, id: sessionId }) && ranAt(period, at),
		);
	}

	/** The same of a request of `agentId`'s CLI heard live, whatever session it is on. */
	billedTo(agentId: AgentId, at: number): boolean {
		return this.#periods.value.some(
			(period) => period.agentId === agentId && ranAt(period, at),
		);
	}

	#open(agentId: AgentId, from = this.#options.now()): void {
		const session = this.#seen.get(agentId);
		this.#periods.value = [
			...this.#periods.value.filter(
				(period) =>
					period.to === undefined ||
					period.to > this.#options.now() - PERIODS_KEPT_MS,
			),
			{ agentId, ...(session === undefined ? {} : { session }), from },
		];
		this.#periods.changedAtOnce();
	}

	/**
	 * The session a round saw the Agent run: its open period takes it, or, where
	 * that is on another session, is closed for one on this from the same start.
	 */
	#claim({ agent, machine, facts }: ClaudeRound): void {
		const id = facts.sessionId;
		if (id === undefined) return;
		const session = { machine, id };
		this.#seen.set(agent.id, session);
		const open = this.#openPeriod(agent.id);
		if (open === undefined || isOnSession(open, session)) return;
		if (open.session === undefined) {
			this.#periods.value = this.#periods.value.map((period) =>
				period === open ? { ...period, session } : period,
			);
			this.#periods.changedAtOnce();
			return;
		}
		this.#close(agent.id);
		this.#open(agent.id, open.from);
	}

	#openPeriod(agentId: AgentId): ApiPeriod | undefined {
		return this.#periods.value.find(
			(period) => period.agentId === agentId && period.to === undefined,
		);
	}

	#close(agentId: AgentId): void {
		const now = this.#options.now();
		const open = this.#openPeriod(agentId);
		this.#periods.value = this.#periods.value.map((period) =>
			period === open ? { ...period, to: now } : period,
		);
		this.#periods.changedAtOnce();
	}

	/** Its CLI runs without the key: off the API. */
	#left(agentId: AgentId): void {
		this.#leaving.delete(agentId);
		if (!this.onApi(agentId)) return;
		this.#options.records.set(agentId, undefined);
		this.#close(agentId);
		this.#options.changed();
	}

	/** Whether the Agent runs on the API key, or may: a start gave it the key, and none since is known to have run without. */
	onApi(agentId: AgentId): boolean {
		return this.#options.records.get(agentId) !== undefined;
	}

	#subscriptionOf(profileId: AgentProfileId): string {
		return this.#options.subscriptionOf?.(profileId) ?? "";
	}

	/** Where the key the settings name is kept; undefined: they name none, or its use is turned off. */
	#keySource(): SecretRef | undefined {
		const { enabled, source } = this.#options.settings();
		return enabled ? source : undefined;
	}

	/** The key's own facts, now: of no subscription. */
	#apiFacts(): Pick<BillingFacts, "keyed" | "apiAllowed"> {
		const source = this.#keySource();
		return {
			keyed:
				source !== undefined && this.#keyState(source)?.kind === "registered",
			apiAllowed: this.#allowance().allowed,
		};
	}

	#facts(subscription: string): BillingFacts {
		const full = this.#full.get(subscription);
		let windowFull = false;
		if (full?.weekly !== undefined) {
			if (this.#weeklyOut(subscription)) windowFull = true;
			else full.weekly = undefined;
		}
		if (full?.["five-hour"] !== undefined) {
			if (limitOver(full["five-hour"], this.#options.now()))
				full["five-hour"] = undefined;
			else if (this.#fiveHourMode() === "auto") windowFull = true;
		}
		return {
			...this.#apiFacts(),
			windowFull,
			apiBeforeExtraUsage: this.#options.settings().api_before_extra_usage,
			extraUsageRemains:
				this.#options.extraUsageRemains?.(subscription) ?? false,
		};
	}

	apiUsable(): boolean {
		return apiUsable(this.#apiFacts());
	}

	/** What a new Claude session of `profile`, or an idle Agent's next turn, is billed to now. */
	choice(profileId: AgentProfileId): BillingChoice {
		const facts = this.#facts(this.#subscriptionOf(profileId));
		const choice = billingChoice(facts);
		this.#noteNoKey(choice !== "api" && this.#wantedWithoutKey(facts));
		this.#noteBlocked(
			choice !== "api" &&
				facts.keyed &&
				billingChoice({ ...facts, apiAllowed: true }) === "api",
		);
		return choice;
	}

	#allowance(): ApiAllowance {
		try {
			return this.#options.apiAllowance?.() ?? { allowed: true };
		} catch (error: unknown) {
			return {
				allowed: false,
				why: "unknown",
				blocked: new Refusal(
					`${LIMIT_UNREAD}: ${failureText(error)}`,
					LIMIT_UNREAD,
				),
			};
		}
	}

	#blocked(): boolean {
		return !this.#allowance().allowed;
	}

	#ladder(): ApiFacts {
		const { enabled, source } = this.#options.settings();
		return {
			enabled,
			source,
			key: source === undefined ? undefined : this.#keyState(source),
			allowance: this.#allowance(),
		};
	}

	/**
	 * The one notice, once per state, that the API was wanted (or an Agent is on
	 * it) and the monthly limit does not allow it.
	 */
	#noteBlocked(wanted: boolean): void {
		const allowance = this.#allowance();
		if (allowance.allowed) {
			this.#blockedNoticed = false;
			return;
		}
		// Being read, it goes on by itself in moments, which the readout says.
		if (allowance.why === "unread") return;
		if (!wanted || this.#blockedNoticed) return;
		this.#blockedNoticed = true;
		this.#options.log(
			`[claude-billing] the API backend is not used: ${allowance.blocked.message}`,
		);
		this.#options.notice(
			`Claude エージェントは API キーを使いません: ${allowance.blocked.shown}。サブスクリプションのまま、またはサブスクリプションに戻ります。`,
		);
	}

	/** The notice of why an Agent is not on the API: no key to be had (`missing`) before the monthly limit, as only the person mends the first. */
	#noteNotSwitched(missing: boolean): void {
		if (missing) this.#noteNoKey(true);
		else this.#noteBlocked(true);
	}

	#keyState(source: SecretRef): KeyState | undefined {
		const { keyState } = this.#options;
		return keyState === undefined ? KEY_REGISTERED : keyState(source);
	}

	/** Whether a key is named but cannot be had now. */
	#keyMissing(): boolean {
		const source = this.#keySource();
		return (
			source !== undefined && this.#keyState(source)?.kind !== "registered"
		);
	}

	#remedy(): KeyRemedy | undefined {
		const source = this.#keySource();
		return source === undefined
			? undefined
			: keyRemedy(source, this.#keyState(source));
	}

	/** Whether the order would put the API key next, had a key been readable. */
	#wantedWithoutKey(facts: BillingFacts): boolean {
		return (
			!facts.keyed &&
			this.#keyMissing() &&
			billingChoice({ ...facts, keyed: true }) === "api"
		);
	}

	/**
	 * The one notice, once per state and what to do about it, that a switch was
	 * wanted and no key can be had. `wanted` false with a key readable again ends
	 * the state. While it is not known whether there is a key nothing is said: the
	 * next round says it.
	 */
	#noteNoKey(wanted: boolean): void {
		if (!wanted) {
			if (!this.#keyMissing()) this.#noKeyNoticed = undefined;
			return;
		}
		const { source } = this.#options.settings();
		const remedy = this.#remedy();
		if (remedy === undefined) return;
		const said = remedy.kind === "register" ? remedy.at : remedy.words;
		if (this.#noKeyNoticed === said) return;
		this.#noKeyNoticed = said;
		this.#options.log(
			`[claude-billing] a switch to the API backend was wanted, but no API key can be read from ${source === undefined ? "anywhere" : describeSource(source)}: Claude Agents stay on the subscription`,
		);
		if (remedy.kind === "register") this.#options.unregistered(remedy.at);
		else
			this.#options.unread(
				`Claude の API キーが使えないため、Claude エージェントはサブスクリプションのままです: リセットを待つか、Extra usage がオンならそれで続行します。${remedy.words}`,
			);
	}

	#sayKeyUnread(agentId: AgentId): void {
		this.#options.log(
			`[claude-billing] ${agentId}: the API key could not be read, so its CLI starts on the subscription on the same session`,
		);
		this.#noteNoKey(true);
	}

	/** Whether the Agent's next start may be given the key: what is known of the keys is worth waiting for. */
	mayBeGivenKey(agentId: AgentId): boolean {
		const next = this.#next.get(agentId);
		return next === undefined ? this.onApi(agentId) : next.kind === "api";
	}

	/**
	 * Asked as each start of the Agent's CLI is put together: whether it is to
	 * be given the key. An Agent to be on the API is refused it, with the one
	 * notice, where none can be had now or the monthly limit does not allow
	 * the API. Whoever asks says next that it was given (`keyGiven`), or could
	 * not be read (`keyNotGiven`).
	 */
	givesKey(agentId: AgentId): boolean {
		if (!this.mayBeGivenKey(agentId)) {
			this.#withoutKey(agentId);
			return false;
		}
		const bar = apiBar(this.#ladder());
		if (bar === undefined) return true;
		this.#withoutKey(agentId);
		this.#options.log(
			`[claude-billing] ${agentId} starts on the CLI (subscription): ${bar.why.message}`,
		);
		this.#noteNotSwitched(this.#keyMissing());
		return false;
	}

	/** The start being put together gives the Agent's CLI the key: said before the CLI has it. */
	keyGiven(agentId: AgentId, key: string): void {
		const next = this.#next.get(agentId);
		const now = this.#options.now();
		this.#next.delete(agentId);
		this.#leaving.delete(agentId);
		const record = this.#options.records.get(agentId);
		const refused = this.#refused.get(agentId) ?? record?.refused;
		this.#options.records.set(agentId, {
			...(next === undefined || next.kind === "cli"
				? (record ?? { since: now, until: undefined })
				: { since: now, ...next.wanted }),
			key,
			...(refused === undefined ? {} : { refused }),
		});
		// On the API with no period open: what was kept of it was lost
		// (`API_PERIODS`), and it is billed from when it went on the API.
		const from =
			this.#openPeriod(agentId) === undefined ? record?.since : undefined;
		this.#close(agentId);
		this.#open(agentId, from);
		this.#options.changed();
	}

	keyOf(agentId: AgentId): string | undefined {
		return this.#options.records.get(agentId)?.key;
	}

	/** The start being put together could not be given the key, which could not be read: it is the CLI's. */
	keyNotGiven(agentId: AgentId): void {
		this.#withoutKey(agentId);
		this.#sayKeyUnread(agentId);
	}

	/** The start being put together is without the key: what runs until it has started may have it. */
	#withoutKey(agentId: AgentId): void {
		this.#next.delete(agentId);
		if (this.onApi(agentId)) this.#leaving.add(agentId);
	}

	/** The Agent's CLI runs as its last start was put together, and what ran before it does not. */
	cliStarted(agentId: AgentId): void {
		this.#switchAgain.delete(agentId);
		if (this.#leaving.has(agentId)) this.#left(agentId);
	}

	/**
	 * Note that `subscription` is out until `until`: the weekly window read at its
	 * switch point, or the 5-hour window read full.
	 */
	noteExhausted(
		until: number | undefined,
		which: PlanWindow,
		subscription: string,
	): void {
		if (until === undefined) return;
		const full = this.#full.get(subscription) ?? {};
		this.#full.set(subscription, full);
		full[which] = Math.max(full[which] ?? 0, until);
	}

	#fiveHourMode(): FiveHourMode {
		return this.#options.settings().api_switch_five_hour;
	}

	/** Whether the weekly window is read at its switch point now. */
	#weeklyOut(subscription: string): boolean {
		const until = this.#full.get(subscription)?.weekly;
		return (
			until !== undefined &&
			!this.#recovered({ since: until, until }, subscription)
		);
	}

	/**
	 * The question standing for this Agent, which stopped at a 5-hour limit and
	 * has no answer yet: one question per limit, whichever of its Agents it is
	 * shown on.
	 */
	askOf(agentId: AgentId): ApiAsk | undefined {
		const noKey = this.#remedy();
		for (const [resetsAt, agents] of this.#asks)
			if (agents.has(agentId))
				return {
					resetsAt: resetOf(resetsAt),
					agents: [...agents.keys()],
					...(noKey === undefined ? {} : { noKey }),
				};
		return undefined;
	}

	/**
	 * The person's answer for the limit `agentId` stopped at, for every Agent
	 * stopped at it.
	 */
	answer(agentId: AgentId, choice: ApiAnswer): void {
		for (const [resetsAt, agents] of this.#asks) {
			if (!agents.has(agentId)) continue;
			if (choice === "api" && this.#keyMissing()) {
				const remedy = this.#remedy();
				const waits = `ため、${WAIT_FOR_RESET}`;
				throw new Refusal(
					remedy === undefined
						? `Claude の API キーがあるかをまだ確かめている${waits}。少し待ってから、もう一度選んでください。`
						: remedy.kind === "register"
							? `Claude の API キーが登録されていない${waits}。`
							: `Claude の API キーを読めない${waits}: ${remedy.words}`,
				);
			}
			const allowance = this.#allowance();
			if (choice === "api" && !allowance.allowed)
				throw new Refusal(
					`${allowance.blocked.message}。${WAIT_FOR_RESET}。`,
					`${allowance.blocked.shown}。${WAIT_FOR_RESET}。`,
				);
			this.#asks.delete(resetsAt);
			this.#answered.add(resetsAt);
			this.#options.log(
				`[claude-billing] the 5-hour limit${untilWords(resetOf(resetsAt))}: ${choice === "api" ? "continue on the API key" : "wait for the reset"}, for ${String(agents.size)} Agent(s)`,
			);
			if (choice === "api")
				for (const agent of agents.values())
					this.#switch(agent, resetOf(resetsAt), "limit");
			this.#options.changed();
			return;
		}
		throw new Error(
			`no question about Claude's 5-hour limit stands for ${agentId}`,
		);
	}

	/** Questions whose limit is over go. */
	#expireAsks(): void {
		const now = this.#options.now();
		let gone = false;
		for (const resetsAt of [...this.#asks.keys()])
			if (limitOver(resetOf(resetsAt), now)) {
				this.#asks.delete(resetsAt);
				gone = true;
			}
		for (const resetsAt of [...this.#answered])
			if (limitOver(resetOf(resetsAt), now)) this.#answered.delete(resetsAt);
		if (gone) this.#options.changed();
	}

	/** Leave the Agent out of any question: it is no longer stopped. */
	#unask(agentId: AgentId): void {
		for (const [resetsAt, agents] of this.#asks)
			if (agents.delete(agentId)) {
				if (agents.size === 0) this.#asks.delete(resetsAt);
				this.#options.changed();
			}
	}

	#ask(agent: Agent, resetsAt: number | undefined): void {
		const key = resetsAt ?? UNKNOWN_RESET;
		if (this.#answered.has(key)) return;
		let agents = this.#asks.get(key);
		const first = agents === undefined;
		agents ??= new Map();
		if (agents.has(agent.id)) return;
		agents.set(agent.id, agent);
		this.#asks.set(key, agents);
		this.#options.changed();
		if (first && this.#keyMissing()) this.#noteNoKey(true);
		else if (first)
			this.#options.notice(
				`Claude の ${planWindowName("five-hour")}の上限で ${agent.name} が停止しました${resetsAt === undefined ? "" : `（${clockTime(resetsAt, this.#options.now())} まで）`}。API キーで続ける（${GO_ON_BY_API_LABEL}）か、リセットを待つ（${WAIT_FOR_RESET_LABEL}）かを選んでください: 選択肢はエージェントに表示され、この上限で停止したすべてのエージェントに適用されます。`,
			);
	}

	/**
	 * The start being put together is to be on the API, for the subscription's
	 * window is full. One already on it, or whose switch either way is this
	 * very start, starts as that says.
	 */
	startOnApi(agent: AgentOnProfile): void {
		if (this.onApi(agent.agentId) || this.#switching.has(agent.agentId)) return;
		this.#next.set(agent.agentId, {
			kind: "api",
			wanted: {
				until: this.#windowsUntil(this.#subscriptionOf(agent.profileId)),
			},
		});
		this.#options.log(
			`[claude-billing] ${agent.agentId} is to start on the API backend: Claude's subscription window is full`,
		);
	}

	/** The reset of the window that puts `subscription`'s Agents on the API now. */
	#windowsUntil(subscription: string): number | undefined {
		const full = this.#full.get(subscription);
		return this.#weeklyOut(subscription) ? full?.weekly : full?.["five-hour"];
	}

	observe(round: ClaudeRound): void {
		const { agent, facts } = round;
		const { status } = facts.observation;
		const outOfCredit = creditStopOf(facts.observation);
		const subscription = this.#subscriptionOf(agent.profile.id);
		this.#agents.set(agent.id, round.agent);
		this.#claim(round);
		if (facts.unasked) return;
		if (this.#switching.has(agent.id)) return;
		if ((this.#switchAgain.get(agent.id) ?? 0) > this.#options.now()) return;
		const record = this.#options.records.get(agent.id);
		if (
			record !== undefined &&
			outOfCredit !== undefined &&
			(this.#refused.get(agent.id) ?? record.refused) !== outOfCredit
		) {
			this.#refused.set(agent.id, outOfCredit);
			this.#options.records.set(agent.id, {
				...record,
				refused: outOfCredit,
			});
			// With no other key the API is out for every Agent: this one goes
			// back by the allowance, with the one notice.
			if (this.#options.creditRefused?.(agent.id, record.key) === "next") {
				this.#nextKey(agent, record);
				return;
			}
		}
		const source = this.#keySource();
		this.#expireAsks();
		const key = source === undefined ? undefined : this.#keyState(source);
		// Not known yet whether there is a key: the next round decides.
		if (source !== undefined && key === undefined) return;
		// Whose switch failed, and which stands at the plan's limit still, does
		// not run on the key, whatever its start may have been given.
		const notThere =
			limitStopOf(facts.observation) !== undefined &&
			this.#switchAgain.has(agent.id);
		if (record === undefined || notThere) {
			if (source === undefined || !billedByDevhub(agent.profile.kind)) {
				this.#unask(agent.id);
				return;
			}
			// A stop whose reset has passed is history, not a reason to switch.
			const stop = limitHolding(facts.observation);
			if (stop === undefined) this.#unask(agent.id);
			else {
				// The CLI stopped: extra usage did not cover the turn.
				const missing = this.#keyMissing();
				const blocked = this.#blocked();
				const switchNow = () => {
					if (missing || blocked) this.#noteNotSwitched(missing);
					else this.#switch(agent, stop.resetsAt, "limit");
				};
				if (this.#weeklyOut(subscription)) {
					switchNow();
					return;
				}
				this.noteExhausted(stop.resetsAt, "five-hour", subscription);
				switch (this.#fiveHourMode()) {
					case "auto":
						switchNow();
						return;
					case "ask":
						if (blocked && !missing) {
							this.#unask(agent.id);
							this.#noteBlocked(true);
						} else this.#ask(agent, stop.resetsAt);
						return;
					case "never":
						return;
				}
			}
			if (agentTurnDone(status) && this.choice(agent.profile.id) === "api")
				this.#switch(agent, this.#windowsUntil(subscription), "window");
			return;
		}
		// What it set going would stop with its CLI.
		if (!agentTurnEnded(status) || agentAtWork(status)) return;
		const leaves = this.#leavesFor(record, agent);
		if (leaves !== undefined) this.#takeOff(agent, leaves);
	}

	/** Why an Agent on the API is to leave it; none: it stays. */
	#leavesFor(
		record: ApiBillingRecord,
		agent: Agent | undefined,
	): Reason | undefined {
		const bar = apiLeave(this.#ladder());
		if (bar !== undefined) return bar.why;
		return this.#recoveredOf(record, agent)
			? {
					message: "Claude's subscription is back",
					shown: "サブスクリプションの枠が戻りました",
				}
			: undefined;
	}

	#takeOff(agent: Agent, why: Reason): void {
		const bar = apiLeave(this.#ladder());
		const missing = bar?.kind === "key-missing";
		const blocked = bar?.kind === "limit";
		if (missing || blocked) this.#noteNotSwitched(missing);
		this.#recover(agent, why, !missing && !blocked);
	}

	/**
	 * `MayWrite`: an Agent that is to leave the API is taken off it here
	 * (`docs/claude-billing.md`, "The hard monthly limit").
	 */
	mayWrite(agentId: AgentId, runs: Runs): string | undefined {
		const record = this.#options.records.get(agentId);
		if (record === undefined) return undefined;
		if (this.#switching.has(agentId))
			return "エージェントの支払い元を切り替えています";
		const agent = this.#agents.get(agentId);
		const leaves = this.#leavesFor(record, agent);
		const now = this.#options.now();
		const again = this.#switchAgain.get(agentId) ?? 0;
		// The subscription being back stops nothing: the API may still be used.
		const allowance = this.#allowance();
		const stopped = allowance.allowed
			? leaves === undefined || this.#recoveredOf(record, agent)
				? undefined
				: "API キーが使えなくなりました"
			: allowance.blocked.shown;
		const tasksUntil =
			runs === "tasks" && leaves !== undefined && stopped !== undefined
				? this.#tasksUntil(agentId)
				: undefined;
		if (
			leaves !== undefined &&
			agent !== undefined &&
			again <= now &&
			(runs === "nothing" || (tasksUntil !== undefined && tasksUntil <= now))
		) {
			this.#onTasks.delete(agentId);
			if (runs === "tasks")
				this.#options.notice(
					`${agent.name} のバックグラウンドのタスクが終わらないため、止めてサブスクリプションに戻し、待っているメッセージを送ります: ${stopped ?? leaves.shown}。`,
				);
			this.#takeOff(agent, leaves);
			return "エージェントをサブスクリプションに戻しています";
		}
		if (stopped === undefined) return undefined;
		if (!allowance.allowed) this.#noteBlocked(true);
		// Nothing takes it off the API: what stops it says itself when it ends.
		if (leaves === undefined) return stopped;
		return `${stopped}。${
			again > now
				? `サブスクリプションに戻せなかったため、${clockTime(again, now)} 以降にもう一度試して送ります。すぐに試すには、${RESTART_THE_SESSION}`
				: tasksUntil !== undefined
					? `動いているバックグラウンドのタスクが終わると、サブスクリプションに戻して送ります（${clockTime(tasksUntil, now)} を過ぎると、タスクを止めて送ります）。すぐに送るには、タスクを止めるか、${RESTART_THE_SESSION}`
					: `${runs === "turn" ? "ターンが終わると、" : ""}サブスクリプションに戻して送ります`
		}`;
	}

	/** Until when a message to `agentId` waits for its background tasks, from when it was first held for them. */
	#tasksUntil(agentId: AgentId): number {
		const now = this.#options.now();
		const kept = this.#onTasks.get(agentId);
		const since =
			kept !== undefined && now - kept.asked < TASKS_WAIT_FORGOTTEN_MS
				? kept.since
				: now;
		this.#onTasks.set(agentId, { since, asked: now });
		return since + TASKS_WAIT_MS;
	}

	/**
	 * The Agents open now: a gone Agent's time on API ends with it, so its
	 * session bills nothing after (resumed later on the subscription, say).
	 * Its record goes with the record store's own `prune`.
	 */
	follow(open: Pick<ReadonlySet<string>, "has">): void {
		for (const agentId of this.#seen.keys())
			if (!open.has(agentId)) this.#seen.delete(agentId);
		for (const kept of [
			this.#next,
			this.#leaving,
			this.#switchAgain,
			this.#refused,
			this.#agents,
			this.#onTasks,
		])
			for (const agentId of kept.keys())
				if (!open.has(agentId)) kept.delete(agentId);
		const gone = this.#periods.value.filter(
			(period) => period.to === undefined && !open.has(period.agentId),
		);
		for (const period of gone) this.#close(period.agentId);
	}

	/** One no round has read yet is known by its reset alone. */
	#recoveredOf(record: ApiBillingRecord, agent: Agent | undefined): boolean {
		return agent === undefined
			? limitOver(record.until, this.#options.now())
			: this.#recovered(record, this.#subscriptionOf(agent.profile.id));
	}

	#recovered(record: ApiBillingRecord, subscription: string): boolean {
		const now = this.#options.now();
		if (limitOver(record.until, now)) return true;
		if (record.stop === true && record.until !== undefined) return false;
		return this.#options.subscriptionBack(record.since, subscription);
	}

	/**
	 * Have the Agent's CLI started again on `next`: whether it was. What it runs
	 * on is written by that start alone (`docs/claude-billing.md`, "Switching").
	 */
	async #startAgain(agent: Agent, next: RunsOnNext): Promise<boolean> {
		const options = this.#options;
		this.#switching.add(agent.id);
		this.#next.set(agent.id, next);
		try {
			await options.restart(agent.id, { limitLifted: next.kind === "api" });
			return true;
		} catch (error: unknown) {
			const first = !this.#switchAgain.has(agent.id);
			this.#switchAgain.set(agent.id, options.now() + SWITCH_AGAIN_MS);
			const onApi = this.onApi(agent.id);
			options.log(
				`[claude-billing] ${agent.id} (${agent.name}) could not be switched ${next.kind === "cli" ? "back to the subscription" : "to the API backend"}, and ${onApi ? "is counted as on the API still" : "stays on the subscription"}: ${failureText(error)}`,
			);
			if (next.kind === "cli" && onApi && first)
				options.notice(
					`${agent.name} を Claude のサブスクリプションに戻せなかったため、まだ API キーで動いているものとして支出を数えています。ターンが動いていなければ ${timeLength(SWITCH_AGAIN_MS)}ごとにもう一度試します。すぐに戻すには、${RESTART_THE_SESSION}。`,
				);
			return false;
		} finally {
			this.#next.delete(agent.id);
			this.#switching.delete(agent.id);
		}
	}

	#switch(
		agent: Agent,
		until: number | undefined,
		why: "limit" | "window",
	): void {
		const options = this.#options;
		void (async () => {
			const started = await this.#startAgain(agent, {
				kind: "api",
				wanted: {
					until,
					...(why === "limit" ? { stop: true as const } : {}),
				},
			});
			// A start that could not be given the key after all has said so.
			if (!started || !this.onApi(agent.id)) return;
			options.log(
				`[claude-billing] ${agent.id} (${agent.name}) switched to the API key: ${why === "limit" ? "stopped at Claude's usage limit" : "Claude's subscription window is full"}${untilWords(until)}`,
			);
			options.notice(`${agent.name} は ${UNTIL_THE_RESET}続行します。`);
		})();
	}

	/** Its key has no credit, and another of the pool is left: its turn, which failed for that, is gone on with by the restart itself. */
	#nextKey(agent: Agent, { until, stop }: ApiBillingRecord): void {
		void (async () => {
			const started = await this.#startAgain(agent, {
				kind: "api",
				wanted: { until, ...(stop === undefined ? {} : { stop }) },
			});
			if (started && this.onApi(agent.id))
				this.#options.notice(
					`${agent.name} は次の API キー（「${this.keyOf(agent.id) ?? "?"}」）で続行します: 前のキーのクレジットが残っていません。`,
				);
			else if (!started)
				this.#options.notice(
					`${agent.name} の API キーのクレジットが残っていませんが、次のキーで起動し直せませんでした。エージェントの${RESTART_SESSION_LABEL}すると、次のキーで続けます。`,
				);
		})();
	}

	#recover(agent: Agent, why: Reason, notice = true): void {
		const options = this.#options;
		void (async () => {
			if (!(await this.#startAgain(agent, { kind: "cli" }))) return;
			options.log(
				`[claude-billing] ${agent.id} (${agent.name}) back on the subscription: ${why.message}`,
			);
			if (notice)
				options.notice(
					`${agent.name} は Claude のサブスクリプションに戻りました: ${why.shown}。`,
				);
		})();
	}
}
