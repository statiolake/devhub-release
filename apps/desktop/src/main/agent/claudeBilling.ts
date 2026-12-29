/**
 * One Claude Agent, two backends: which one each Claude GUI Agent runs on
 * (`[claude] api_switch`, `docs/claude-billing.md`).
 *
 * - **Subscription** — the Claude CLI in stream-json mode, signed in to the
 *   plan (as always).
 * - **API** — the same CLI with the API key from the secret store as
 *   `ANTHROPIC_API_KEY` (`conversation/claude/apiKeyStart.ts`), billed to the
 *   linked Console organization, which the plan's monthly API credits cover.
 *
 * The page shows one Claude Agent either way, with an "API" tag while it is
 * on the key. Both run the same session (`~/.claude/projects`), and a switch
 * is a restart of the Agent's host on that session, between turns.
 *
 * # The order
 *
 * The subscription first: its 5-hour and weekly windows are the scarce
 * resource, and they reset. Once one is full:
 *
 * 1. the API key, while the month's API spend is below the hard limit
 *    (`api_before_extra_usage`, on by default): the credits expire unused at
 *    the end of the cycle, extra usage costs money;
 * 2. extra usage, while the plan has some left (the CLI spends it by itself);
 * 3. the API key again, as the last resort, once extra usage is off or gone,
 *    still only below the limit.
 *
 * The limit is `[claude] api_monthly_limit_usd`, a hard one (`apiAllowance`
 * in `apiSpend.ts`): 0, the default, never uses the API; above 0, the API is
 * used only while DevHub's tracked spend this month (its own Agents'
 * API-billed requests at list price, `apiSpend.ts`) is below it, and not
 * while the API reports the credit balance too low. Once the API is not
 * allowed, nothing switches to it, Agents on it go back to the CLI when
 * idle, and one notice says why.
 *
 * What is detectable:
 * - a window read full by the usage reader (`get_usage`: 5-hour or weekly at
 *   100%, with its reset): an idle Agent is switched before its next turn,
 *   and new sessions start on the key;
 * - a limit stop (the CLI's word that a turn was cut short: extra usage off,
 *   used up, or not covering it): that Agent is switched, and its
 *   conversation, told that the limit is not the API's, goes on
 *   (`RestartOptions.limitLifted`).
 *
 * # On the API
 *
 * An Agent is on the API from the start that gives its CLI the key until one
 * that does not has started, or the Agent is gone. That is written down as
 * the start is put together, before the CLI has the key (`keyGiven`: the
 * record, and the period its requests are counted by), and taken back only
 * once its CLI has started on something else (`cliStarted`). A switch asks
 * for a start and writes nothing: one that failed on the way leaves what was
 * known, and an Agent that may run on the key is counted as one that does.
 *
 * A turn already running when its window fills goes on on extra usage, if
 * the plan has it on, until it ends: nothing can move a running turn, and the
 * CLI gives no warning before extra usage starts.
 *
 * # Back
 *
 * Once the subscription is back — the reset the stop or the window named has
 * passed (`limitOver`), or the usage reader reads every Claude
 * window below 100% after the switch — each Agent on API is restarted on its
 * session on the CLI, only while no turn of it runs, nor what one set going.
 *
 * Every Claude Agent can be on the key, on this Mac or another machine: the
 * key is placed on the Agent's machine for each start. What another machine's
 * CLI is signed in to is taken as the usage readout's account. The accounts
 * are folders of this Mac (`claudeAccounts.ts`), so only an Agent here moves
 * between them: `accountsHere` is where that is asked.
 */

import { TRANSCRIPTS_BACK_MS } from "../tokenUsage/tokenUsageService.js";
import { paidRouteOf } from "../../model/purposeUsability.js";
import { limitStopOf } from "../../model/agentReading.js";
import type { EntryId } from "../../model/conversation.js";
import type { KeyState, KeyRemedy, ApiAsk } from "../../model/apiKey.js";
import type { AgentWire } from "../../ipc/appShell.js";
import { apiBar } from "./apiBar.js";
import {
	type AgentId,
	agentIdWritten,
	type AgentProfileId,
	type SessionId,
} from "../../model/ids.js";
import { type MachineId, isThisMachine } from "../../model/machineId.js";
import type { KeptValue } from "../storage/keptFile.js";
import type { ClaudeConfig } from "../../model/configTables/claude.js";
import type { AgentLastTurn } from "../../model/agentReading.js";
import type { Agent } from "../../model/agent.js";
import type {
	AgentProfileKind,
	AgentProfile,
} from "../../model/agentProfile.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import {
	agentAtWork,
	agentTurnEnded,
	agentTurnDone,
} from "../../model/agentStatus.js";
import { limitOver } from "../../model/conversationReadings.js";
import { clockTime } from "../../model/clockTime.js";
import { failureText } from "../../model/failure.js";
import { isRecord } from "../../model/record.js";
import { JsonShapeRefused, type LeaveOut } from "../storage/jsonFile.js";
import { type Reason, Refusal } from "../../model/refusal.js";
import {
	accountWindows,
	planWindowOf,
	type PlanWindow,
	hasReset,
} from "../../model/usage.js";
import type { UsageWindow, SeenUsageWindow } from "../../model/usage.js";
import type { UsedTokens } from "../../model/tokenRequest.js";
import type { Runs } from "./conversation/conversation.js";
import type { RestartOptions } from "./conversation/handle.js";
import {
	describeSource,
	keyRemedy,
	type ApiKeySource,
} from "./apiKeySource.js";
import type { ApiAllowance } from "./apiSpend.js";
import {
	RecordRefused,
	type AgentRecordStore,
	type AgentRecordsKind,
} from "./conversation/agentRecords.js";
import {
	API_KEY_VARIABLE,
	type ApiKeyStart,
	AUTH_TOKEN_VARIABLE,
} from "./conversation/claude/apiKeyStart.js";
import { DAY_MS } from "../../model/clock.js";
import type { ApiAnswer } from "../../ipc/conversation.js";

export {
	apiKeySource,
	describeSource,
	type ApiKeySource,
} from "./apiKeySource.js";

/** Whether DevHub decides what an Agent of `kind` is billed to: Claude's, wherever it runs (above). */
export function billedByDevhub(kind: AgentProfileKind): boolean {
	return kind === "claude";
}

/** Whether an Agent of `kind` on `machine` may move between the accounts, which are this Mac's folders (above). */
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
	 * A limit stop put it there (the CLI's word, `until` its reset), not a
	 * window the usage reader read full. With a reset named, that reset alone
	 * ends it: the reader's account windows do not show every window that
	 * stops a turn (a per-model week), so reading them below says nothing
	 * about this one. Absent: a window, or a record kept from before.
	 */
	readonly stop?: true;
	/** The key its last start was given, by reference. */
	readonly key?: string;
	/** The turn end refused for want of credit that was acted on last (`creditRefused`). */
	readonly refused?: string;
}

/** What a switch to the API wants of the start it asks for: the rest of the record is the start's. */
type WantedOnApi = Pick<ApiBillingRecord, "until" | "stop">;

export const API_BILLING_RECORDS: AgentRecordsKind<ApiBillingRecord> = {
	id: agentIdWritten,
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

/**
 * The variables that make Claude Code bill a key rather than the plan it is
 * signed in to: the Console API key, and a bearer token (a gateway's, say).
 * Claude Code in `-p` stream-json mode, a GUI Agent's CLI, uses either one
 * when its environment has it. (`CLAUDE_CODE_OAUTH_TOKEN` is the plan's.)
 */
export const CLAUDE_KEY_VARIABLES: readonly string[] = [
	API_KEY_VARIABLE,
	AUTH_TOKEN_VARIABLE,
];

/** What an Agent's launch was given, as far as its billing goes: names only. */
export type LaunchCredentials = Pick<
	AgentProfile,
	"kind" | "env" | "secretEnv"
>;

/**
 * The variable through which a Claude profile hands its CLI a key
 * (`[[agent_profiles]] secret_env = { ANTHROPIC_API_KEY = "<reference>" }`), if it
 * does: read off the launch DevHub built, by name, never the value.
 */
export function profileKeyVariable(
	launch: LaunchCredentials,
): string | undefined {
	if (launch.kind !== "claude") return undefined;
	return CLAUDE_KEY_VARIABLES.find(
		(name) =>
			launch.secretEnv.has(name) || (launch.env.get(name) ?? "").trim() !== "",
	);
}

/**
 * Why an Agent's session is billed to an API key, if it is — the one place
 * that decides it, for the snapshot's `billing` (its row's tag, the band over
 * its conversation): put on the key by `api_switch` (`onApi`), or
 * started with a key by its profile. Neither: the plan's subscription.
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

/** What a Claude Agent's next turn is billed to, by the order above. */
export type BillingChoice = "subscription" | "api" | "extra-usage";

export interface BillingFacts {
	/** A subscription window is read full now (or a stop named a reset still ahead). */
	readonly windowFull: boolean;
	/** `api_switch` on and a key named. */
	readonly keyed: boolean;
	/** `api_before_extra_usage`. */
	readonly apiBeforeExtraUsage: boolean;
	/** The hard monthly limit allows the API now (`apiAllowance`). */
	readonly apiAllowed: boolean;
	/** The plan's extra usage is on with some left. */
	readonly extraUsageRemains: boolean;
}

/** A key readable and the hard monthly limit allowing the API now. */
export function apiUsable(
	facts: Pick<BillingFacts, "keyed" | "apiAllowed">,
): boolean {
	return facts.keyed && facts.apiAllowed;
}

/**
 * The order: subscription, then API (below the limit), then extra usage, then
 * API (below the limit). For one Claude Agent, which has no other profile.
 * Purpose sessions apply it across profiles: every plan of the chain first, then
 * this order's paid routes (`paidRouteFrom`, `model/purposeUsability.ts`).
 */
export function billingChoice(facts: BillingFacts): BillingChoice {
	if (!facts.windowFull) return "subscription";
	const paid = paidRouteOf({
		api: apiUsable(facts),
		extra: facts.extraUsageRemains,
		apiFirst: facts.apiBeforeExtraUsage,
	});
	return paid ?? "subscription";
}

/**
 * The percentage of `window` at which a Claude Agent switches to the API key:
 * the weekly window's at `api_switch_weekly_percent`, to keep some of it for
 * interactive work; every other (the 5-hour) only when it is exhausted, 100.
 */
export function switchPercent(
	window: UsageWindow,
	weeklyPercent: number,
): number {
	return planWindowOf(window) === "weekly" ? weeklyPercent : 100;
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
		window.usedPercent !== undefined &&
		window.usedPercent >= switchPercent(window, weeklyPercent) &&
		window.resetsAt !== undefined &&
		!hasReset(window, now)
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
 * background tasks it set going, which its start on the subscription stops:
 * one that never ends holds it no longer.
 */
export const TASKS_WAIT_MS = 30 * 60_000;

/** Not asked about for this long, a wait for background tasks is over: the next is one of its own. */
const TASKS_WAIT_FORGOTTEN_MS = 60_000;

/** The key of the Agents stopped at a limit that named no reset. */
const UNKNOWN_RESET = -1;

/** What a round read of a Claude GUI Agent, which the model is told after. */
export interface ClaudeRound {
	readonly agent: Agent;
	/** The machine it runs on (`machineIdOf`): the key is placed there. */
	readonly machine: MachineId;
	readonly status: AgentStatus;
	/** The CLI session it runs, as its conversation says; undefined: not known yet. */
	readonly session: SessionId | undefined;
	/** What it stands stopped at: a usage limit, or no API credit left. */
	readonly stopped: AgentLastTurn["stopped"];
	/** Its program ended, and nobody has had a word for it since (`Transcript.unasked`): it is moved nowhere, which would start it. */
	readonly unasked: boolean;
}

/** A Claude session on a machine: where a period's requests are written. */
export interface PeriodSession {
	readonly machine: MachineId;
	readonly id: SessionId;
}

/**
 * A stretch of time one Agent ran on API billing, and the session it ran
 * then; open while `to` is undefined.
 *
 * The session is what bills: a request counts as API-billed when its
 * session's period covers its time (`billedAt`), whether its Agent is still
 * open or not. A period opens with the session its Agent was last seen
 * running, or none for a new session, which the next round's sighting fills
 * in from the period's start. Each start on the API opens its own, so a
 * different session seen while it is open is one that start or a `/clear`
 * after it began: it is billed from the period's start too, and the one
 * before it no more (`#claim`). A period without
 * one — opened before a session was seen, or kept from before periods
 * carried one — bills nothing.
 */
export interface ApiPeriod {
	readonly agentId: AgentId;
	readonly session?: PeriodSession;
	readonly from: number;
	readonly to?: number;
}

/** Whether `period` was going on at `at`: from its start to its end, both counted. */
function ranAt(period: ApiPeriod, at: number): boolean {
	return period.from <= at && (period.to === undefined || at <= period.to);
}

/** Whether `period` ran on `session`. */
function isOnSession(period: ApiPeriod, session: PeriodSession): boolean {
	return (
		period.session?.machine === session.machine &&
		period.session.id === session.id
	);
}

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
	readonly settings: () => {
		readonly enabled: boolean;
		readonly source: ApiKeySource | undefined;
		readonly apiBeforeExtraUsage: boolean;
		/** `api_switch_five_hour`: what a 5-hour limit does; absent: ask. */
		readonly fiveHour?: FiveHourMode;
	};
	/**
	 * What is known of the key at `source` (`KeyProbe.state`: cheap, cached
	 * briefly, never the key), nothing yet included; absent: it is there. The
	 * key is given only where it is.
	 */
	readonly keyState?: (source: ApiKeySource) => KeyState | undefined;
	readonly records: AgentRecordStore<ApiBillingRecord>;
	/** Restart the Agent's host on its session; the start asks what it is given (`givesKey`). */
	readonly restart: (
		agentId: AgentId,
		options?: RestartOptions,
	) => Promise<void>;
	/**
	 * The subscription an Agent of this profile runs on, by a name of its own:
	 * windows are a subscription's, and one that is out says nothing of an
	 * Agent on another. Absent: there is one.
	 */
	readonly subscriptionOf?: (profile: AgentProfileId) => string;
	/** Whether `subscription` is read as back since `since`. */
	readonly subscriptionBack: (since: number, subscription: string) => boolean;
	/** Whether extra usage of `subscription` remains, as the usage endpoint last said; absent: never. */
	readonly extraUsageRemains?: (subscription: string) => boolean;
	/** Whether the hard monthly limit allows the API now (`apiAllowance`); absent: it does. */
	readonly apiAllowance?: () => ApiAllowance;
	/**
	 * A turn of an Agent on the API was refused for want of credit on `key`,
	 * said once of each: whether another key is left. With none the API is
	 * unusable (`apiAllowance` then says so) until the state clears.
	 */
	readonly creditRefused?: (
		agentId: AgentId,
		key: string | undefined,
	) => "next" | "none";
	readonly now: () => number;
	/** A line for the log: never the key, which main never holds. */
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

export class ClaudeBilling {
	readonly #options: ClaudeBillingOptions;
	/** Agents being switched now, either way: one switch at a time each. */
	readonly #switching = new Set<AgentId>();
	/** When one whose switch failed may be switched again. */
	readonly #switchAgain = new Map<AgentId, number>();
	/**
	 * What the next start of an Agent's CLI is to run on, where that is not
	 * what it is on: the API, with why its record will say it is there, or the
	 * CLI itself.
	 */
	readonly #next = new Map<AgentId, WantedOnApi | "cli">();
	/**
	 * The turn end refused for want of credit that was acted on last, of each
	 * Agent: it stands until a turn runs, whatever its CLI is started on
	 * meanwhile, and says nothing of a key given after it.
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
		{ weekly?: number | undefined; fiveHour?: number | undefined }
	>();
	/** The Agents stopped at one 5-hour limit, asked about together, by its reset. */
	readonly #asks = new Map<number, Map<string, Agent>>();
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
	billedAt(machine: MachineId, session: SessionId, at: number): boolean {
		return this.#periods.value.some(
			(period) =>
				isOnSession(period, { machine, id: session }) && ranAt(period, at),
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
	 * The session a round saw the Agent run: its open period, if any, bills
	 * it from its start; one on another session is closed now, and one on this
	 * opened in its place.
	 */
	#claim({ agent, machine, session: id }: ClaudeRound): void {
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

	#subscriptionOf(profile: AgentProfileId): string {
		return this.#options.subscriptionOf?.(profile) ?? "";
	}

	/** The key's own facts, now: of no subscription. */
	#apiFacts(): Pick<BillingFacts, "keyed" | "apiAllowed"> {
		const { enabled, source } = this.#options.settings();
		return {
			keyed:
				enabled &&
				source !== undefined &&
				this.#keyState(source) === "registered",
			apiAllowed: this.#allowance().allowed,
		};
	}

	/** The facts the order is decided on for an Agent on `subscription`, now. */
	#facts(subscription: string): BillingFacts {
		const full = this.#full.get(subscription);
		let windowFull = false;
		if (full?.weekly !== undefined) {
			if (this.#weeklyOut(subscription)) windowFull = true;
			else full.weekly = undefined;
		}
		if (full?.fiveHour !== undefined) {
			if (limitOver(full.fiveHour, this.#options.now()))
				full.fiveHour = undefined;
			else if (this.#fiveHourMode() === "auto") windowFull = true;
		}
		return {
			...this.#apiFacts(),
			windowFull,
			apiBeforeExtraUsage: this.#options.settings().apiBeforeExtraUsage,
			extraUsageRemains:
				this.#options.extraUsageRemains?.(subscription) ?? false,
		};
	}

	/**
	 * Whether the API key may be used now: `api_switch` on, a key readable and
	 * the hard monthly limit allowing it (`apiAllowance`: a limit above $0 and
	 * this month's spend known and below it). The one test both `billingChoice`
	 * and the purposes' paid pass (`viaApi`, `purposeUsability.ts`) go by.
	 */
	apiUsable(): boolean {
		return apiUsable(this.#apiFacts());
	}

	/** What a new Claude session of `profile`, or an idle Agent's next turn, is billed to now. */
	choice(profile: AgentProfileId): BillingChoice {
		const facts = this.#facts(this.#subscriptionOf(profile));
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
					`月間の API 上限を確かめられませんでした: ${failureText(error)}`,
					"月間の API 上限を確かめられませんでした",
				),
			};
		}
	}

	/** Whether the monthly limit keeps Claude off the API now. */
	#blocked(): boolean {
		return !this.#allowance().allowed;
	}

	/** Whether that takes an Agent off the API: a spend being read does not, for it is whole in moments; one that cannot be read does. */
	#pastLimit(): boolean {
		const allowance = this.#allowance();
		return !allowance.allowed && allowance.why !== "unread";
	}

	/**
	 * The one notice, once per state, that the API was wanted (or an Agent is
	 * on it) and the monthly limit does not allow it. The state ends once the
	 * limit allows the API again.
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

	#keyState(source: ApiKeySource): KeyState | undefined {
		const { keyState } = this.#options;
		return keyState === undefined ? "registered" : keyState(source);
	}

	/** Whether a key is named but cannot be had now. */
	#keyMissing(): boolean {
		const { enabled, source } = this.#options.settings();
		return (
			enabled && source !== undefined && this.#keyState(source) !== "registered"
		);
	}

	/** What the person does about a named key that cannot be had; undefined: it can, or it is not known yet. */
	#remedy(): KeyRemedy | undefined {
		const { enabled, source } = this.#options.settings();
		return !enabled || source === undefined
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
	 * wanted and no key can be had: Agents stay on the subscription (its resume
	 * at the reset, or extra usage). `wanted` false with a key readable again
	 * ends the state. While it is not known whether there is a key nothing is
	 * said: the next round says it.
	 */
	#noteNoKey(wanted: boolean): void {
		if (!wanted) {
			if (!this.#keyMissing()) this.#noKeyNoticed = undefined;
			return;
		}
		const { source } = this.#options.settings();
		const remedy = this.#remedy();
		if (remedy === undefined) return;
		const said = remedy.register ?? remedy.hint;
		if (this.#noKeyNoticed === said) return;
		this.#noKeyNoticed = said;
		this.#options.log(
			`[claude-billing] a switch to the API backend was wanted, but no API key can be read from ${source === undefined ? "anywhere" : describeSource(source)}: Claude Agents stay on the subscription`,
		);
		if (remedy.register !== undefined)
			this.#options.unregistered(remedy.register);
		else
			this.#options.unread(
				`Claude の API キーが使えないため、Claude エージェントはサブスクリプションのままです: リセットを待つか、Extra usage がオンならそれで続行します。${remedy.hint}`,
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
		return next === undefined ? this.onApi(agentId) : next !== "cli";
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
		const { enabled, source } = this.#options.settings();
		const bar = apiBar({
			enabled,
			source,
			key: source === undefined ? undefined : this.#keyState(source),
			allowance: this.#allowance(),
		});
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
			...(next === undefined || next === "cli"
				? (record ?? { since: now, until: undefined })
				: { since: now, ...next }),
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

	/** The key an Agent on the API was given at its last start, by reference. */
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
	 * Note that `subscription` is out until `until`: the weekly window
	 * read at its switch point (`api_switch_weekly_percent`), or the 5-hour
	 * window read full, which switches only as `api_switch_five_hour` says.
	 */
	noteExhausted(
		until: number | undefined,
		which: PlanWindow,
		subscription: string,
	): void {
		if (until === undefined) return;
		const full = this.#full.get(subscription) ?? {};
		this.#full.set(subscription, full);
		if (which === "five-hour")
			full.fiveHour = Math.max(full.fiveHour ?? 0, until);
		else full.weekly = Math.max(full.weekly ?? 0, until);
	}

	#fiveHourMode(): FiveHourMode {
		return this.#options.settings().fiveHour ?? "ask";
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
	 * The question standing for this Agent: it stopped at a 5-hour limit, with
	 * `api_switch_five_hour = "ask"`, and nobody has answered yet. One question
	 * per limit, whichever of its Agents it is shown on.
	 */
	askOf(agentId: AgentId): ApiAsk | undefined {
		const noKey = this.#remedy();
		for (const [resetsAt, agents] of this.#asks)
			if (agents.has(agentId))
				return {
					resetsAt: resetsAt === UNKNOWN_RESET ? undefined : resetsAt,
					agents: [...agents.values()].map((agent) => agent.name),
					...(noKey === undefined ? {} : { noKey }),
				};
		return undefined;
	}

	/**
	 * The person's answer for the limit `agentId` stopped at, for every Agent
	 * stopped at it: 「API で続ける」 switches them all to the API key and
	 * tells each to go on; 「待つ」 leaves them for the reset, when the
	 * subscription's own resume goes on with them as before.
	 */
	answer(agentId: AgentId, choice: ApiAnswer): void {
		for (const [resetsAt, agents] of this.#asks) {
			if (!agents.has(agentId)) continue;
			if (choice === "api" && this.#keyMissing()) {
				const remedy = this.#remedy();
				const waits = "ため、エージェントはリセットを待ちます";
				throw new Refusal(
					remedy === undefined
						? `Claude の API キーがあるかをまだ確かめている${waits}。少し待ってから、もう一度選んでください。`
						: remedy.hint === undefined
							? `Claude の API キーが登録されていない${waits}。`
							: `Claude の API キーを読めない${waits}: ${remedy.hint}`,
				);
			}
			const allowance = this.#allowance();
			if (choice === "api" && !allowance.allowed)
				throw new Refusal(
					`${allowance.blocked.message}。エージェントはリセットを待ちます。`,
					`${allowance.blocked.shown}。エージェントはリセットを待ちます。`,
				);
			this.#asks.delete(resetsAt);
			this.#answered.add(resetsAt);
			this.#options.log(
				`[claude-billing] the 5-hour limit${untilWords(resetsAt === UNKNOWN_RESET ? undefined : resetsAt)}: ${choice === "api" ? "continue on the API key" : "wait for the reset"}, for ${String(agents.size)} Agent(s)`,
			);
			if (choice === "api")
				for (const agent of agents.values())
					this.#switch(
						agent,
						resetsAt === UNKNOWN_RESET ? undefined : resetsAt,
						"limit",
					);
			this.#options.changed();
			return;
		}
		throw new Error(
			`no question about Claude's 5-hour limit stands for ${agentId}`,
		);
	}

	/** Questions whose limit is over go: the subscription's resume takes over. */
	#expireAsks(): void {
		const now = this.#options.now();
		let gone = false;
		for (const resetsAt of [...this.#asks.keys()])
			if (resetsAt !== UNKNOWN_RESET && limitOver(resetsAt, now)) {
				this.#asks.delete(resetsAt);
				gone = true;
			}
		for (const resetsAt of [...this.#answered])
			if (resetsAt !== UNKNOWN_RESET && limitOver(resetsAt, now))
				this.#answered.delete(resetsAt);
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
				`Claude の 5 時間枠の上限で ${agent.name} が停止しました${resetsAt === undefined ? "" : `（${clockTime(resetsAt, this.#options.now())} まで）`}。API キーで続ける（API で続ける）か、リセットを待つ（待つ）かを選んでください: 選択肢はエージェントに表示され、この上限で停止したすべてのエージェントに適用されます。`,
			);
	}

	/**
	 * The start being put together is to be on the API, for the subscription's
	 * window is full. One already on it, or whose switch either way is this
	 * very start, starts as that says.
	 */
	startOnApi(agentId: AgentId, profile: AgentProfileId): void {
		if (this.onApi(agentId) || this.#switching.has(agentId)) return;
		this.#next.set(agentId, {
			until: this.#windowsUntil(this.#subscriptionOf(profile)),
		});
		this.#options.log(
			`[claude-billing] ${agentId} is to start on the API backend: Claude's subscription window is full`,
		);
	}

	/** The reset of the window that puts `subscription`'s Agents on the API now. */
	#windowsUntil(subscription: string): number | undefined {
		const full = this.#full.get(subscription);
		return this.#weeklyOut(subscription) ? full?.weekly : full?.fiveHour;
	}

	/** One Claude GUI Agent, read by a round. */
	observe(round: ClaudeRound): void {
		const { agent, status, stopped } = round;
		const subscription = this.#subscriptionOf(agent.profile.id);
		this.#agents.set(agent.id, round.agent);
		this.#claim(round);
		if (round.unasked) return;
		if (this.#switching.has(agent.id)) return;
		if ((this.#switchAgain.get(agent.id) ?? 0) > this.#options.now()) return;
		const record = this.#options.records.get(agent.id);
		if (
			record !== undefined &&
			stopped?.kind === "credit" &&
			(this.#refused.get(agent.id) ?? record.refused) !== stopped.entry
		) {
			this.#refused.set(agent.id, stopped.entry);
			this.#options.records.set(agent.id, {
				...record,
				refused: stopped.entry,
			});
			// With no other key the API is out for every Agent: this one goes
			// back by the allowance, with the one notice.
			if (this.#options.creditRefused?.(agent.id, record.key) === "next") {
				this.#nextKey(agent, record);
				return;
			}
		}
		const { enabled, source } = this.#options.settings();
		this.#expireAsks();
		const key = source === undefined ? undefined : this.#keyState(source);
		// Not known yet whether there is a key: the next round decides.
		if (enabled && source !== undefined && key === undefined) return;
		// Whose switch failed, and which stands at the plan's limit still, does
		// not run on the key, whatever its start may have been given.
		const notThere =
			stopped?.kind === "limit" && this.#switchAgain.has(agent.id);
		if (record === undefined || notThere) {
			if (
				!enabled ||
				source === undefined ||
				!billedByDevhub(agent.profile.kind)
			) {
				this.#unask(agent.id);
				return;
			}
			const stop = limitStopOf({ lastTurn: { stopped } });
			// A stop whose reset has passed is history, not a reason to switch.
			const stale = stop?.over === true;
			if (stop === undefined || stale) this.#unask(agent.id);
			if (stop !== undefined && !stale) {
				// The CLI stopped: extra usage did not cover the turn. The weekly
				// window at its switch point switches; the 5-hour asks, or as set.
				// No key can be read: it stays on the subscription, for its
				// resume at the reset (or extra usage), with the one notice.
				// Not allowed by the monthly limit: the same, with its own notice.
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
		// What it set going would stop with its CLI; a turn that failed is over
		// as one that ended well is, and the next would run on the key.
		if (!agentTurnEnded(status) || agentAtWork(status)) return;
		const leaves = this.#leavesFor(record, agent);
		if (leaves !== undefined) this.#takeOff(agent, leaves);
	}

	/** Why an Agent on the API is to leave it; none: it stays. */
	#leavesFor(
		record: ApiBillingRecord,
		agent: Agent | undefined,
	): Reason | undefined {
		const { enabled, source } = this.#options.settings();
		if (!enabled)
			return {
				message: "the API backend was turned off",
				shown: "API キーでの続行がオフになりました",
			};
		if (source === undefined)
			return {
				message: "no API key source is named",
				shown: "使う API キーが設定されていません",
			};
		// It has the key it was started with: only one that is gone from the
		// store takes it off the API, not one that cannot be read now.
		if (this.#keyState(source) === "missing")
			return {
				message: "the API key is registered no more",
				shown: "API キーの登録がなくなりました",
			};
		if (this.#pastLimit())
			return {
				message: "the monthly API limit does not allow the API",
				shown: "API の月の上限に達しました",
			};
		return this.#recoveredOf(record, agent)
			? {
					message: "Claude's subscription is back",
					shown: "サブスクリプションの枠が戻りました",
				}
			: undefined;
	}

	#takeOff(agent: Agent, why: Reason): void {
		const { enabled, source } = this.#options.settings();
		const missing =
			enabled && source !== undefined && this.#keyState(source) === "missing";
		const blocked = this.#pastLimit();
		if (missing || blocked) this.#noteNotSwitched(missing);
		this.#recover(agent, why, !missing && !blocked);
	}

	/**
	 * Asked before each message to the Agent's CLI (`MayWrite`), whatever its
	 * last turn came to: why it may not run on the key it has, and what frees
	 * the message. One to leave the API is taken off it here, once nothing of
	 * it runs or its background tasks were waited for long enough
	 * (`TASKS_WAIT_MS`), and the message goes to what it is started on next.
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
				? `サブスクリプションに戻せなかったため、${clockTime(again, now)} 以降にもう一度試して送ります。すぐに試すには、エージェントのセッションを再起動してください`
				: tasksUntil !== undefined
					? `動いているバックグラウンドのタスクが終わると、サブスクリプションに戻して送ります（${clockTime(tasksUntil, now)} を過ぎると、タスクを止めて送ります）。すぐに送るには、タスクを止めるか、エージェントのセッションを再起動してください`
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
		// A stop that named its reset is over at that reset, not before: the
		// window that stopped it may be one the reader does not weigh (a
		// per-model week). Taken back early, the Agent's next turn stops at
		// the same limit and is switched again: on the API only while a turn
		// runs, on the subscription between turns, its "API" band coming and
		// going with each turn.
		if (record.stop === true && record.until !== undefined) return false;
		return this.#options.subscriptionBack(record.since, subscription);
	}

	/**
	 * Have the Agent's CLI started again on `next`: whether it was. What it
	 * runs on is written by that start (`keyGiven`, `cliStarted`), so a restart
	 * that failed on the way leaves what was known of it; it is tried again
	 * after `SWITCH_AGAIN_MS`, or by the person's own restart.
	 */
	async #startAgain(agent: Agent, next: WantedOnApi | "cli"): Promise<boolean> {
		const options = this.#options;
		this.#switching.add(agent.id);
		this.#next.set(agent.id, next);
		try {
			await options.restart(agent.id, { limitLifted: next !== "cli" });
			return true;
		} catch (error: unknown) {
			const first = !this.#switchAgain.has(agent.id);
			this.#switchAgain.set(agent.id, options.now() + SWITCH_AGAIN_MS);
			const onApi = this.onApi(agent.id);
			options.log(
				`[claude-billing] ${agent.id} (${agent.name}) could not be switched ${next === "cli" ? "back to the subscription" : "to the API backend"}, and ${onApi ? "is counted as on the API still" : "stays on the subscription"}: ${failureText(error)}`,
			);
			if (next === "cli" && onApi && first)
				options.notice(
					`${agent.name} を Claude のサブスクリプションに戻せなかったため、まだ API キーで動いているものとして支出を数えています。ターンが動いていなければ 5 分ごとにもう一度試します。すぐに戻すには、エージェントのセッションを再起動してください。`,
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
				until,
				...(why === "limit" ? { stop: true as const } : {}),
			});
			// A start that could not be given the key after all has said so.
			if (!started || !this.onApi(agent.id)) return;
			options.log(
				`[claude-billing] ${agent.id} (${agent.name}) switched to the API key: ${why === "limit" ? "stopped at Claude's usage limit" : "Claude's subscription window is full"}${untilWords(until)}`,
			);
			options.notice(
				`${agent.name} は Claude のサブスクリプションがリセットされるまで API キーで続行します。`,
			);
		})();
	}

	/** Its key has no credit, and another of the pool is left: its turn, which failed for that, is gone on with by the restart itself. */
	#nextKey(agent: Agent, { until, stop }: ApiBillingRecord): void {
		void (async () => {
			const started = await this.#startAgain(agent, {
				until,
				...(stop === undefined ? {} : { stop }),
			});
			if (started && this.onApi(agent.id))
				this.#options.notice(
					`${agent.name} は次の API キー（「${this.keyOf(agent.id) ?? "?"}」）で続行します: 前のキーのクレジットが残っていません。`,
				);
			else if (!started)
				this.#options.notice(
					`${agent.name} の API キーのクレジットが残っていませんが、次のキーで起動し直せませんでした。エージェントのセッションを再起動すると、次のキーで続けます。`,
				);
		})();
	}

	#recover(agent: Agent, why: Reason, notice = true): void {
		const options = this.#options;
		void (async () => {
			if (!(await this.#startAgain(agent, "cli"))) return;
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
