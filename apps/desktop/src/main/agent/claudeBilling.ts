/**
 * One Claude Agent, two backends: which one each Claude GUI Agent runs on
 * (`[claude] api_switch`, `docs/claude-billing.md`).
 *
 * - **Subscription** — the Claude CLI in stream-json mode, signed in to the
 *   plan (as always).
 * - **API** — the Claude Agent SDK's `query()` with the API key from the
 *   secret store (`conversation/claude/sdkBridge.ts`), billed to the linked
 *   Console organization as Agent SDK usage, which the plan's monthly API
 *   credits cover.
 *
 * The page shows one Claude Agent either way, with an "API" tag while it is
 * on the SDK. Both run the same session (`~/.claude/projects`), and a switch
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
 *   and new sessions start on the SDK;
 * - a limit stop (the CLI's word that a turn was cut short: extra usage off,
 *   used up, or not covering it): that Agent is switched and told to go on
 *   (`[agents] resume_after_limit_message`).
 *
 * A turn already running when its window fills goes on on extra usage, if
 * the plan has it on, until it ends: nothing can move a running turn, and the
 * CLI gives no warning before extra usage starts.
 *
 * # Back
 *
 * Once the subscription is back — the reset the stop or the window named has
 * passed (plus `RECOVERY_MARGIN_MS`), or the usage reader reads every Claude
 * window below 100% after the switch — each Agent on API is restarted on its
 * session on the CLI, only while it is idle.
 *
 * Only an Agent on this Mac can be on the SDK: the bridge runs DevHub's own
 * Electron and the SDK's bundled Claude Code, which an SSH host does not have.
 */

import type { AgentStatus } from "../../model/domain.js";
import { describeSource, type ApiKeySource } from "./apiKeySource.js";
import type { ApiAllowance } from "./apiSpend.js";
import {
	RecordRefused,
	type AgentRecordStore,
	type AgentRecordsKind,
} from "./conversation/agentRecords.js";
import { CLAUDE_ACCOUNT_WINDOWS } from "./conversation/claude/decode.js";

export {
	apiKeySource,
	describeSource,
	type ApiKeySource,
} from "./apiKeySource.js";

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
}

export const API_BILLING_RECORDS: AgentRecordsKind<ApiBillingRecord> = {
	key: "api",
	lost: "no Claude Agent is known to be on the API backend, so none is switched back by itself",
	decode: (value, agentId) => {
		const record = value as Partial<Record<keyof ApiBillingRecord, unknown>>;
		if (
			typeof value !== "object" ||
			value === null ||
			typeof record.since !== "number" ||
			!(record.until === undefined || typeof record.until === "number") ||
			!(record.stop === undefined || record.stop === true)
		)
			throw new RecordRefused(
				`the API billing of ${agentId} is not a time and a reset`,
			);
		return {
			since: record.since,
			until: record.until,
			...(record.stop === true ? { stop: true as const } : {}),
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
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
];

/** What an Agent's launch was given, as far as its billing goes: names only. */
export interface LaunchCredentials {
	readonly kind: string;
	/** The profile's plain variables (a non-empty key here is refused at the start, but bills if it runs). */
	readonly env: ReadonlyMap<string, string>;
	/** The profile's variables read from DevHub's secret store, by the store's name. */
	readonly secrets: ReadonlyMap<string, string>;
}

/**
 * The variable through which a Claude profile hands its CLI a key
 * (`[[agent_profiles]] secrets = { ANTHROPIC_API_KEY = "<name>" }`), if it
 * does: read off the launch DevHub built, by name, never the value.
 */
export function profileKeyVariable(
	launch: LaunchCredentials,
): string | undefined {
	if (launch.kind !== "claude") return undefined;
	return CLAUDE_KEY_VARIABLES.find(
		(name) =>
			launch.secrets.has(name) || (launch.env.get(name) ?? "").trim() !== "",
	);
}

/**
 * Why an Agent's session is billed to an API key, if it is — the one place
 * that decides it, for the snapshot's `billing` (its row's tag, the band over
 * its conversation): put on the SDK backend by `api_switch` (`onApi`), or
 * started with a key by its profile. Neither: the plan's subscription.
 */
export function apiBillingOf(
	onSwitch: boolean,
	launch: LaunchCredentials | undefined,
): "api_switch" | "profile" | undefined {
	if (onSwitch) return "api_switch";
	if (launch !== undefined && profileKeyVariable(launch) !== undefined)
		return "profile";
	return undefined;
}

/** How long after a known reset the subscription is taken as back: the CLI's clock and ours differ. */
export const RECOVERY_MARGIN_MS = 30_000;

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
	const api = apiUsable(facts);
	if (api && facts.apiBeforeExtraUsage) return "api";
	if (facts.extraUsageRemains) return "extra-usage";
	return api ? "api" : "subscription";
}

/** A subscription window as the usage reader reads it. */
export interface BillingWindow {
	readonly window?: string;
	readonly durationMinutes?: number;
	readonly usedPercent?: number;
	readonly resetsAt?: number;
	readonly seenAt?: number;
}

const WEEK_MINUTES = 7 * 24 * 60;

/**
 * The percentage of `window` at which a Claude Agent switches to the API key:
 * the weekly window's at `api_switch_weekly_percent`, to keep some of it for
 * interactive work; every other (the 5-hour) only when it is exhausted, 100.
 */
export function switchPercent(
	window: BillingWindow,
	weeklyPercent: number,
): number {
	const weekly =
		window.durationMinutes === WEEK_MINUTES || window.window === "7-day";
	return weekly ? weeklyPercent : 100;
}

/**
 * The windows that say whether Claude's subscription is out — the API
 * switch's, and whether a purpose can start a Claude session
 * (`profileUnusable`): the account's own, five-hour and seven-day
 * (`CLAUDE_ACCOUNT_WINDOWS`), each only when the plan has it — a plan with no
 * five-hour limit (Ultra) goes by its week alone. A per-model week (`7-day
 * Opus`, …) full stops only that model, so it neither moves every Agent to
 * the API key nor, read by the reader no more, holds them there.
 */
export function claudeAccountWindows<T extends BillingWindow>(
	windows: readonly T[],
): readonly T[] {
	return windows.filter(
		(window) =>
			window.window !== undefined && CLAUDE_ACCOUNT_WINDOWS.has(window.window),
	);
}

/**
 * The windows that say whether a CLI's account runs short (`cli`): Claude's
 * account windows (`claudeAccountWindows`; a per-model week stops only
 * that model), and every window of any other CLI. The one reading for
 * whether a profile can start a session and whether the orchestrator saves.
 */
export function accountWindows<T extends BillingWindow>(
	cli: string,
	windows: readonly T[],
): readonly T[] {
	return cli === "claude" ? claudeAccountWindows(windows) : windows;
}

/** The windows read at or past their switch point now: each one's reset, and which it is. */
export function windowsAtSwitch(
	windows: readonly BillingWindow[],
	weeklyPercent: number,
	now: number,
): readonly {
	readonly resetsAt: number;
	readonly which: "weekly" | "five-hour";
}[] {
	return claudeAccountWindows(windows).flatMap((window) =>
		window.usedPercent !== undefined &&
		window.usedPercent >= switchPercent(window, weeklyPercent) &&
		window.resetsAt !== undefined &&
		window.resetsAt > now
			? [
					{
						resetsAt: window.resetsAt,
						which:
							switchPercent(window, weeklyPercent) === 100 && !isWeekly(window)
								? ("five-hour" as const)
								: ("weekly" as const),
					},
				]
			: [],
	);
}

function isWeekly(window: BillingWindow): boolean {
	return window.durationMinutes === WEEK_MINUTES || window.window === "7-day";
}

/** Whether every window reads below its switch point, read after `since`: the subscription is back. */
export function windowsBelowSwitch(
	windows: readonly BillingWindow[],
	weeklyPercent: number,
	since: number,
): boolean {
	const account = claudeAccountWindows(windows);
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
export type FiveHourMode = "ask" | "auto" | "never";

/** A question standing on the Agents one 5-hour limit stopped. */
export interface ApiAsk {
	/** When the limit resets; undefined: the CLI did not say. */
	readonly resetsAt: number | undefined;
	/** The names of every Agent the answer covers. */
	readonly agents: readonly string[];
	/**
	 * No API key can be read now: 「API で続ける」 is not offered, and this
	 * says how to add one instead (a command, never the key).
	 */
	readonly noKey?: { readonly hint: string | undefined };
}

/** The key of the Agents stopped at a limit that named no reset. */
const UNKNOWN_RESET = -1;

/** One Claude GUI Agent as a round reads it. */
export interface BillingAgent {
	readonly agentId: string;
	readonly name: string;
	readonly status: AgentStatus;
	/** The machine it runs on (`runtimeIdFor`); `"local"`, this Mac, is the only place the SDK backend runs. */
	readonly machine: string;
	/** The CLI session it runs, as its conversation says; undefined: not known yet. */
	readonly session: string | undefined;
	/** Stopped at a usage limit, with when it resets if the CLI said. */
	readonly limitStop: { readonly resetsAt: number | undefined } | undefined;
	/** Its latest turn was refused: the organization has no API credit left. */
	readonly creditStop?: boolean;
	/** The profile it was started with (`claudeAccounts.ts`). */
	readonly profile?: string;
}

/** A Claude session on a machine: where a period's requests are written. */
export interface PeriodSession {
	readonly machine: string;
	readonly id: string;
}

/**
 * A stretch of time one Agent ran on API billing, and the session it ran
 * then; open while `to` is undefined.
 *
 * The session is what bills: a request counts as API-billed when its
 * session's period covers its time (`billedAt`), whether its Agent is still
 * open or not. A period opens with the session its Agent was last seen
 * running, or none for a new session, which the next round's sighting fills
 * in from the period's start; a different session seen while it is open
 * closes it and opens the next on that session (`#claim`). A period without
 * one — opened before a session was seen, or kept from before periods
 * carried one — bills nothing.
 */
export interface ApiPeriod {
	readonly agentId: string;
	readonly session?: PeriodSession;
	readonly from: number;
	readonly to?: number;
}

/** How long the periods are kept: past the month the Task Manager sums. */
const PERIODS_KEPT_MS = 40 * 24 * 60 * 60 * 1000;

export interface ClaudeBillingOptions {
	/** Where the periods on API are kept across a restart (`api-periods.json`); absent: in memory. */
	readonly periods?: {
		load(): readonly ApiPeriod[];
		save(periods: readonly ApiPeriod[]): void;
	};
	readonly settings: () => {
		readonly enabled: boolean;
		readonly source: ApiKeySource | undefined;
		readonly apiBeforeExtraUsage: boolean;
		/** `api_switch_five_hour`: what a 5-hour limit does; absent: ask. */
		readonly fiveHour?: FiveHourMode;
		/** How to add the key when none can be read (`addKeyHint`). */
		readonly keyHint?: string;
	};
	/**
	 * Whether a key can be read from `source` now (`KeyProbe`: cheap, cached
	 * briefly, never the key); absent: it can. The SDK backend is chosen only
	 * where it can.
	 */
	readonly keyReadable?: (source: ApiKeySource) => boolean;
	/** The bridge could not read the key after all: forget any cached "yes". */
	readonly keyRefused?: () => void;
	readonly records: AgentRecordStore<ApiBillingRecord>;
	/** Restart the Agent's host on its session; it starts the backend `onApi` says. */
	readonly restart: (agentId: string) => Promise<void>;
	/** Tell the Agent to go on, after a limit stop. */
	readonly goOn: (agentId: string) => Promise<void>;
	/** Whether the usage reader reads Claude's subscription back since `since`. */
	readonly subscriptionBack: (since: number) => boolean;
	/** Whether Claude's extra usage remains, as the usage endpoint last said; absent: never. */
	readonly extraUsageRemains?: () => boolean;
	/** Whether the hard monthly limit allows the API now (`apiAllowance`); absent: it does. */
	readonly apiAllowance?: () => ApiAllowance;
	/**
	 * An Agent on API was refused for want of credit: the API is unusable
	 * (`apiAllowance` then says so) until the state clears.
	 */
	readonly creditExhausted?: () => void;
	readonly now: () => number;
	/** A line for the log: never the key, which main never holds. */
	readonly log: (line: string) => void;
	/** One notice for the person, per switch. */
	readonly notice: (text: string) => void;
	/** The Agents on API changed: the rows and headers redraw. */
	readonly changed: () => void;
}

export class ClaudeBilling {
	readonly #options: ClaudeBillingOptions;
	/** Agents being switched now, either way: one switch at a time each. */
	readonly #switching = new Set<string>();
	/** The last reset a full window or a limit stop named, while the subscription is out. */
	#exhaustedUntil: number | undefined;
	/** The 5-hour window's reset, while it is read full or an Agent stopped at it. */
	#fiveHourUntil: number | undefined;
	/** The Agents stopped at one 5-hour limit, asked about together, by its reset. */
	readonly #asks = new Map<number, Map<string, BillingAgent>>();
	/** The 5-hour limits answered 「待つ」 (or already switched), by reset: not asked again. */
	readonly #answered = new Set<number>();
	/** The one notice that a switch was wanted with no key is out: not again until that changes. */
	#noKeyNoticed = false;
	/** The one notice that the monthly limit keeps Claude off the API is out: not again until it allows it. */
	#blockedNoticed = false;

	#periods: ApiPeriod[];
	/** The session each Agent was last seen running, by a round. */
	readonly #seen = new Map<string, PeriodSession>();

	constructor(options: ClaudeBillingOptions) {
		this.#options = options;
		this.#periods = [...(options.periods?.load() ?? [])];
	}

	/**
	 * Whether a request of `session` on `machine` at `at` was API-billed: some
	 * period ran on that session then. The one test of DevHub's API spend and
	 * the Task Manager's tally (`apiBilledTotals`).
	 */
	billedAt(machine: string, session: string, at: number): boolean {
		return this.#periods.some(
			(period) =>
				period.session?.machine === machine &&
				period.session.id === session &&
				period.from <= at &&
				(period.to === undefined || at <= period.to),
		);
	}

	#open(agentId: string): void {
		const now = this.#options.now();
		const session = this.#seen.get(agentId);
		this.#periods = [
			...this.#periods.filter(
				(period) =>
					period.to === undefined || period.to > now - PERIODS_KEPT_MS,
			),
			{ agentId, ...(session === undefined ? {} : { session }), from: now },
		];
		this.#options.periods?.save(this.#periods);
	}

	/**
	 * The session a round saw the Agent run: its open period, if any, bills
	 * it — the period without one from its start, a period on another session
	 * closed now and the next opened on this one.
	 */
	#claim(agent: BillingAgent): void {
		if (agent.session === undefined) return;
		const session = { machine: agent.machine, id: agent.session };
		this.#seen.set(agent.agentId, session);
		const open = this.#periods.find(
			(period) => period.agentId === agent.agentId && period.to === undefined,
		);
		if (
			open === undefined ||
			(open.session?.machine === session.machine &&
				open.session.id === session.id)
		)
			return;
		if (open.session === undefined) {
			this.#periods = this.#periods.map((period) =>
				period === open ? { ...period, session } : period,
			);
			this.#options.periods?.save(this.#periods);
			return;
		}
		this.#close(agent.agentId);
		this.#open(agent.agentId);
	}

	#close(agentId: string): void {
		const now = this.#options.now();
		this.#periods = this.#periods.map((period) =>
			period.agentId === agentId && period.to === undefined
				? { ...period, to: now }
				: period,
		);
		this.#options.periods?.save(this.#periods);
	}

	/** Whether the Agent runs on the SDK backend (API billing). */
	onApi(agentId: string): boolean {
		return this.#options.records.get(agentId) !== undefined;
	}

	/** The facts the order is decided on, now. */
	facts(): BillingFacts {
		const { enabled, source, apiBeforeExtraUsage } = this.#options.settings();
		const keyed = enabled && source !== undefined && this.#readable(source);
		const until = this.#exhaustedUntil;
		let windowFull = false;
		if (until !== undefined) {
			if (this.#recovered({ since: until, until }))
				this.#exhaustedUntil = undefined;
			else windowFull = true;
		}
		const fiveHour = this.#fiveHourUntil;
		if (fiveHour !== undefined) {
			if (this.#options.now() >= fiveHour + RECOVERY_MARGIN_MS)
				this.#fiveHourUntil = undefined;
			else if (this.#fiveHourMode() === "auto") windowFull = true;
		}
		return {
			windowFull,
			keyed,
			apiBeforeExtraUsage,
			apiAllowed: this.#allowance().allowed,
			extraUsageRemains: this.#options.extraUsageRemains?.() ?? false,
		};
	}

	/**
	 * Whether the API key may be used now: `api_switch` on, a key readable and
	 * the hard monthly limit allowing it (`apiAllowance`: a limit above $0 and
	 * this month's spend known and below it). The one test both `billingChoice`
	 * and the purposes' paid pass (`viaApi`, `purposeUsability.ts`) go by.
	 */
	apiUsable(): boolean {
		return apiUsable(this.facts());
	}

	/** What a new Claude session, or an idle Agent's next turn, is billed to now. */
	choice(): BillingChoice {
		const facts = this.facts();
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
				blocked: `the monthly API limit could not be checked: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	/** Whether the monthly limit keeps Claude off the API now. */
	#blocked(): boolean {
		return !this.#allowance().allowed;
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
		if (!wanted || this.#blockedNoticed) return;
		this.#blockedNoticed = true;
		this.#options.log(
			`[claude-billing] the API backend is not used: ${allowance.blocked}`,
		);
		this.#options.notice(
			`Claude Agents do not use the API key: ${allowance.blocked}. They stay on, or go back to, the subscription.`,
		);
	}

	#readable(source: ApiKeySource): boolean {
		const probe = this.#options.keyReadable;
		if (probe === undefined) return true;
		try {
			return probe(source);
		} catch {
			return false;
		}
	}

	/** Whether a key is named but none can be read now. */
	#keyMissing(): boolean {
		const { enabled, source } = this.#options.settings();
		return enabled && source !== undefined && !this.#readable(source);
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
	 * The one notice, once per state, that a switch was wanted and no key can
	 * be read: Agents stay on the subscription (its resume at the reset, or
	 * extra usage). `wanted` false with a key readable again ends the state.
	 */
	#noteNoKey(wanted: boolean): void {
		if (!wanted) {
			if (!this.#keyMissing()) this.#noKeyNoticed = false;
			return;
		}
		if (this.#noKeyNoticed) return;
		this.#noKeyNoticed = true;
		const { source, keyHint } = this.#options.settings();
		this.#options.log(
			`[claude-billing] a switch to the API backend was wanted, but no API key can be read from ${source === undefined ? "anywhere" : describeSource(source)}: Claude Agents stay on the subscription`,
		);
		this.#options.notice(
			`No Claude API key is registered${source === undefined ? "" : ` (${describeSource(source)})`}, so Claude Agents stay on the subscription: they wait for the reset, or go on on extra usage if it is on.${keyHint === undefined ? "" : ` To add one: ${keyHint}`}`,
		);
	}

	/**
	 * The bridge could not read the key at its launch (a race, a Keychain
	 * denial) and ran the CLI in its place, on the same session
	 * (`sdkBridgeMain.ts`): the Agent is on the subscription now. One notice.
	 */
	keyRefused(agentId: string): void {
		this.#options.keyRefused?.();
		if (this.#options.records.get(agentId) !== undefined) {
			this.#options.records.set(agentId, undefined);
			this.#close(agentId);
			this.#options.changed();
		}
		this.#options.log(
			`[claude-billing] ${agentId}: the SDK backend could not read the API key, so it runs on the CLI (subscription) on the same session`,
		);
		this.#noteNoKey(true);
	}

	/**
	 * At a launch or restart of an Agent recorded on API: whether its key can
	 * be read now. No: its record goes (it starts on the CLI) and the one
	 * notice is raised.
	 */
	launchesOnApi(agentId: string): boolean {
		if (this.#options.records.get(agentId) === undefined) return false;
		const missing = this.#keyMissing();
		const blocked = this.#blocked();
		if (!missing && !blocked) return true;
		this.#options.records.set(agentId, undefined);
		this.#close(agentId);
		this.#options.changed();
		this.#options.log(
			`[claude-billing] ${agentId} starts on the CLI (subscription): ${missing ? "no API key can be read" : "the monthly API limit does not allow the API"}`,
		);
		if (missing) this.#noteNoKey(true);
		else this.#noteBlocked(true);
		return false;
	}

	/** Whether a new Claude session starts on the SDK backend (and Claude counts as usable). */
	exhausted(): boolean {
		return this.choice() === "api";
	}

	/**
	 * Note that Claude's subscription is out until `until`: the weekly window
	 * read at its switch point (`api_switch_weekly_percent`), or the 5-hour
	 * window read full, which switches only as `api_switch_five_hour` says.
	 */
	noteExhausted(
		until: number | undefined,
		which: "weekly" | "five-hour" = "weekly",
	): void {
		if (until === undefined) return;
		if (which === "five-hour")
			this.#fiveHourUntil = Math.max(this.#fiveHourUntil ?? 0, until);
		else this.#exhaustedUntil = Math.max(this.#exhaustedUntil ?? 0, until);
	}

	#fiveHourMode(): FiveHourMode {
		return this.#options.settings().fiveHour ?? "ask";
	}

	/** Whether the weekly window is read at its switch point now. */
	#weeklyOut(): boolean {
		const until = this.#exhaustedUntil;
		return until !== undefined && !this.#recovered({ since: until, until });
	}

	/**
	 * The question standing for this Agent: it stopped at a 5-hour limit, with
	 * `api_switch_five_hour = "ask"`, and nobody has answered yet. One question
	 * per limit, whichever of its Agents it is shown on.
	 */
	askOf(agentId: string): ApiAsk | undefined {
		for (const [resetsAt, agents] of this.#asks)
			if (agents.has(agentId))
				return {
					resetsAt: resetsAt === UNKNOWN_RESET ? undefined : resetsAt,
					agents: [...agents.values()].map((agent) => agent.name),
					...(this.#keyMissing()
						? { noKey: { hint: this.#options.settings().keyHint } }
						: {}),
				};
		return undefined;
	}

	/**
	 * The person's answer for the limit `agentId` stopped at, for every Agent
	 * stopped at it: 「API で続ける」 switches them all to the SDK backend and
	 * tells each to go on; 「待つ」 leaves them for the reset, when the
	 * subscription's own resume goes on with them as before.
	 */
	answer(agentId: string, choice: "api" | "wait"): void {
		for (const [resetsAt, agents] of this.#asks) {
			if (!agents.has(agentId)) continue;
			if (choice === "api" && this.#keyMissing())
				throw new Error(
					"no Claude API key is registered, so the Agent waits for the reset",
				);
			const allowance = this.#allowance();
			if (choice === "api" && !allowance.allowed)
				throw new Error(
					`${allowance.blocked}, so the Agent waits for the reset`,
				);
			this.#asks.delete(resetsAt);
			this.#answered.add(resetsAt);
			this.#options.log(
				`[claude-billing] the 5-hour limit${resetsAt === UNKNOWN_RESET ? "" : ` until ${new Date(resetsAt).toISOString()}`}: ${choice === "api" ? "continue on the API key" : "wait for the reset"}, for ${String(agents.size)} Agent(s)`,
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

	/** Questions whose reset has passed go: the subscription's resume takes over. */
	#expireAsks(): void {
		const now = this.#options.now();
		let gone = false;
		for (const resetsAt of [...this.#asks.keys()])
			if (resetsAt !== UNKNOWN_RESET && now >= resetsAt) {
				this.#asks.delete(resetsAt);
				gone = true;
			}
		for (const resetsAt of [...this.#answered])
			if (resetsAt !== UNKNOWN_RESET && now >= resetsAt + RECOVERY_MARGIN_MS)
				this.#answered.delete(resetsAt);
		if (gone) this.#options.changed();
	}

	/** Leave the Agent out of any question: it is no longer stopped. */
	#unask(agentId: string): void {
		for (const [resetsAt, agents] of this.#asks)
			if (agents.delete(agentId)) {
				if (agents.size === 0) this.#asks.delete(resetsAt);
				this.#options.changed();
			}
	}

	#ask(agent: BillingAgent, resetsAt: number | undefined): void {
		const key = resetsAt ?? UNKNOWN_RESET;
		if (this.#answered.has(key)) return;
		let agents = this.#asks.get(key);
		const first = agents === undefined;
		agents ??= new Map();
		if (agents.has(agent.agentId)) return;
		agents.set(agent.agentId, agent);
		this.#asks.set(key, agents);
		this.#options.changed();
		if (first && this.#keyMissing()) this.#noteNoKey(true);
		else if (first)
			this.#options.notice(
				`Claude's 5-hour limit stopped ${agent.name}${resetsAt === undefined ? "" : ` until ${new Date(resetsAt).toLocaleTimeString()}`}. Continue on the API key (API で続ける), or wait for the reset (待つ): the choice is on the Agent, and covers every Agent stopped at this limit.`,
			);
	}

	/** A new Claude session started directly on API: recorded as a switch would be. */
	startedOnApi(agentId: string): void {
		this.#options.records.set(agentId, {
			since: this.#options.now(),
			until: this.#exhaustedUntil,
		});
		this.#open(agentId);
		this.#options.log(
			`[claude-billing] ${agentId} starts on the API backend: Claude's subscription window is full`,
		);
		this.#options.changed();
	}

	/** One Claude GUI Agent, read by a round. */
	observe(agent: BillingAgent): void {
		this.#claim(agent);
		if (this.#switching.has(agent.agentId)) return;
		const record = this.#options.records.get(agent.agentId);
		// No credit left: the API is out for every Agent; this one goes back
		// once idle, by the allowance, with the one notice.
		if (record !== undefined && agent.creditStop === true)
			this.#options.creditExhausted?.();
		const { enabled, source } = this.#options.settings();
		this.#expireAsks();
		if (record === undefined) {
			if (!enabled || source === undefined || agent.machine !== "local") {
				this.#unask(agent.agentId);
				return;
			}
			const stop = agent.limitStop;
			// A stop whose reset has passed is history, not a reason to switch.
			const stale =
				stop?.resetsAt !== undefined &&
				this.#options.now() >= stop.resetsAt + RECOVERY_MARGIN_MS;
			if (stop === undefined || stale) this.#unask(agent.agentId);
			if (stop !== undefined && !stale) {
				// The CLI stopped: extra usage did not cover the turn. The weekly
				// window at its switch point switches; the 5-hour asks, or as set.
				// No key can be read: it stays on the subscription, for its
				// resume at the reset (or extra usage), with the one notice.
				// Not allowed by the monthly limit: the same, with its own notice.
				const missing = this.#keyMissing();
				const blocked = this.#blocked();
				if (this.#weeklyOut()) {
					if (missing) this.#noteNoKey(true);
					else if (blocked) this.#noteBlocked(true);
					else this.#switch(agent, stop.resetsAt, "limit");
					return;
				}
				this.noteExhausted(stop.resetsAt, "five-hour");
				switch (this.#fiveHourMode()) {
					case "auto":
						if (missing) this.#noteNoKey(true);
						else if (blocked) this.#noteBlocked(true);
						else this.#switch(agent, stop.resetsAt, "limit");
						return;
					case "ask":
						if (blocked && !missing) {
							this.#unask(agent.agentId);
							this.#noteBlocked(true);
						} else this.#ask(agent, stop.resetsAt);
						return;
					case "never":
						return;
				}
			}
			if (agent.status === "idle" && this.choice() === "api")
				this.#switch(
					agent,
					this.#weeklyOut() ? this.#exhaustedUntil : this.#fiveHourUntil,
					"window",
				);
			return;
		}
		if (agent.status !== "idle") return;
		const missing = this.#keyMissing();
		const blocked = this.#blocked();
		const why = !enabled
			? "the API backend was turned off"
			: source === undefined
				? "no API key source is named"
				: missing
					? "no API key can be read"
					: blocked
						? "the monthly API limit does not allow the API"
						: this.#recovered(record)
							? "Claude's subscription is back"
							: undefined;
		if (why === undefined) return;
		if (missing) this.#noteNoKey(true);
		else if (blocked) this.#noteBlocked(true);
		this.#recover(agent, why, !missing && !blocked);
	}

	/**
	 * The Agents open now: a gone Agent's time on API ends with it, so its
	 * session bills nothing after (resumed later on the subscription, say).
	 * Its record goes with the record store's own `prune`.
	 */
	follow(open: ReadonlySet<string>): void {
		for (const agentId of this.#seen.keys())
			if (!open.has(agentId)) this.#seen.delete(agentId);
		const gone = this.#periods.filter(
			(period) => period.to === undefined && !open.has(period.agentId),
		);
		for (const period of gone) this.#close(period.agentId);
	}

	#recovered(record: ApiBillingRecord): boolean {
		const now = this.#options.now();
		if (record.until !== undefined && now >= record.until + RECOVERY_MARGIN_MS)
			return true;
		// A stop that named its reset is over at that reset, not before: the
		// window that stopped it may be one the reader does not weigh (a
		// per-model week). Taken back early, the Agent's next turn stops at
		// the same limit and is switched again: on the API only while a turn
		// runs, on the subscription between turns, its "API" band coming and
		// going with each turn.
		if (record.stop === true && record.until !== undefined) return false;
		return this.#options.subscriptionBack(record.since);
	}

	#switch(
		agent: BillingAgent,
		until: number | undefined,
		why: "limit" | "window",
	): void {
		const options = this.#options;
		this.#switching.add(agent.agentId);
		void (async () => {
			try {
				options.records.set(agent.agentId, {
					since: options.now(),
					until,
					...(why === "limit" ? { stop: true as const } : {}),
				});
				this.#open(agent.agentId);
				options.changed();
				await options.restart(agent.agentId);
				const reset =
					until === undefined ? "" : ` until ${new Date(until).toISOString()}`;
				options.log(
					`[claude-billing] ${agent.agentId} (${agent.name}) switched to the API backend: ${why === "limit" ? "stopped at Claude's usage limit" : "Claude's subscription window is full"}${reset}`,
				);
				options.notice(
					`${agent.name} goes on with the API key (Agent SDK) until Claude's subscription resets.`,
				);
				if (why === "limit") await options.goOn(agent.agentId);
			} catch (error: unknown) {
				options.records.set(agent.agentId, undefined);
				this.#close(agent.agentId);
				options.changed();
				options.log(
					`[claude-billing] ${agent.agentId} (${agent.name}) could not be switched to the API backend: ${error instanceof Error ? error.message : String(error)}`,
				);
			} finally {
				this.#switching.delete(agent.agentId);
			}
		})();
	}

	#recover(agent: BillingAgent, why: string, notice = true): void {
		const options = this.#options;
		this.#switching.add(agent.agentId);
		void (async () => {
			try {
				options.records.set(agent.agentId, undefined);
				this.#close(agent.agentId);
				options.changed();
				await options.restart(agent.agentId);
				options.log(
					`[claude-billing] ${agent.agentId} (${agent.name}) back on the subscription: ${why}`,
				);
				if (notice)
					options.notice(
						`${agent.name} is back on Claude's subscription: ${why}.`,
					);
			} catch (error: unknown) {
				options.log(
					`[claude-billing] ${agent.agentId} (${agent.name}) could not be switched back to the subscription: ${error instanceof Error ? error.message : String(error)}`,
				);
			} finally {
				this.#switching.delete(agent.agentId);
			}
		})();
	}
}
