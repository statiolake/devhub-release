/**
 * How much of Claude's and Codex's rate limits is used, app-wide.
 *
 * Two kinds of reading arrive here, through the one entry `observe`. DevHub
 * asks each CLI's account itself, in the background (`usageReaders.ts`: one
 * process per CLI, asked at a cadence), so the readout is there without a GUI
 * Agent having run a turn. And the running GUI Agents report the same limits
 * on their own (`usage.rateLimits` on a conversation's `usage` event —
 * Claude's `rate_limit_event`, Codex's `account/rateLimits/updated`). A limit
 * belongs to the account, not to whoever read it, so every reading of one CLI
 * is a reading of the same limits, and the readout keeps one reading per
 * window of each CLI — Claude's five-hour, seven-day and per-model weeks,
 * whichever the plan has, Codex's primary and secondary — in the order they
 * were first reported.
 *
 * Which reading of a window is the latest is decided by the reading, not by when it
 * arrived. A conversation replays its journal when DevHub starts, so the order
 * readings arrive in across Agents and the reader says nothing about which is
 * newer. Within one
 * window usage only grows, and a later window resets later: so the reading
 * with the later reset is newer, and between two of the same window, the one
 * with more used. A reading that does not say when it resets cannot be
 * compared, and then the one that arrived last wins.
 *
 * "The same window" is two resets within `SAME_RESET_MS` of each other, not
 * two equal ones. The sources do not say one reset the same way: Claude's
 * usage endpoint (`get_usage`) answers `14:59:59.559705` with a fraction that
 * differs from one request to the next, and its stream's `rate_limit_event`
 * says whole seconds, `15:00:00`. Compared exactly, a reading whose fraction
 * happened to be the largest yet — or any GUI Agent's whole second — held
 * the window, and every later reading of it lost as "older" until the window
 * reset or DevHub restarted: the readout froze while every read succeeded.
 * Two different windows of one limit are a whole window apart, hours at the
 * least, so a few minutes of slack never joins two.
 *
 * # Freshness: one fact, whichever source
 *
 * The wire says per CLI when its limits were last read and by what (`read`):
 * DevHub's reader reading the account, or a GUI Agent's report that moved the
 * readout to a newer reading. Only a report that moves it counts for an
 * Agent: a usage event repeats the conversation's last rate limits with every
 * token count, and a journal replayed at start says old ones again, so a
 * report that changes nothing proves nothing about now. A reader's reading
 * counts whatever it says, since it was asked just now. The readers use the
 * same fact (`agentReadAt`) to skip a reading while live Agents keep the
 * readout moving (`usageReaders.ts`).
 *
 * Beside it, the reader's latest attempt when that gave nothing (`problem`),
 * so the readout can say that what it shows is old, and why.
 *
 * Besides windows, the reader can say two things of a CLI (`note`): that the
 * sign-in has no plan limits, and that the CLI's command is not on this Mac.
 * Each is the reader's latest word, replaced by the next one; a reading of
 * windows from the reader clears it. It sits beside the windows rather than
 * replacing them, and the Sidebar shows windows when there are any.
 *
 * # Which windows are shown
 *
 * A window is shown only while the latest complete reading of the account
 * reports it. The reader's reading is complete — it asks the account for
 * every window its plan has — so a window absent from it is one the plan no
 * longer has (a five-hour limit gone after a change of plan), and the readout
 * drops it (`retain`); a reading of no plan limits drops every window. A GUI
 * Agent's report may name one window only, so it adds and moves windows but
 * never drops one. An attempt that gave nothing (`problem`) is unread, not a
 * reading of no windows: it drops nothing, and the readout says it is old.
 *
 * A CLI nothing has reported for is said to be unknown rather than zero.
 */

import type {
	ExtraUsageWire,
	UsageLimitsWire,
	UsageNoteWire,
} from "../../ipc/contract.js";
import type {
	ConversationEvent,
	RateLimit,
	ExtraUsage,
	UsageReading,
} from "../../model/conversation.js";
import type { AgentId, AgentProfileKind } from "../../model/domain.js";

/**
 * The CLIs whose accounts have plan limits DevHub reads — the background
 * reader asks them, and they are the two with a GUI Agent that reports them.
 */
export const LIMITED_CLIS = ["claude", "codex"] as const;
export type LimitedCli = (typeof LIMITED_CLIS)[number];

/**
 * How far apart two resets of one window may be said (see the top of this
 * file): far more than any source's rounding, far less than a window.
 */
export const SAME_RESET_MS = 10 * 60_000;

/** Why DevHub's reader's latest attempt at one CLI gave nothing, as the wire says it. */
export type UsageReaderProblem = NonNullable<
	UsageLimitsWire["clis"][number]["problem"]
>;

/** Who read a CLI's limits last, as the wire says it. */
export type UsageRead = NonNullable<UsageLimitsWire["clis"][number]["read"]>;

/**
 * The readout with, per window, when its reading was last taken or confirmed
 * (`seenAt`, epoch ms): what `devhub --tell usage` says, with its age.
 */
export interface UsageReport {
	/**
	 * `[claude] api_switch` on: whether its API key is registered (can be
	 * read now), yes or no, never the key; absent: the switch is off.
	 */
	readonly claudeApiKey?: boolean;
	readonly clis: readonly (Omit<UsageLimitsWire["clis"][number], "windows"> & {
		readonly windows?: readonly (NonNullable<
			UsageLimitsWire["clis"][number]["windows"]
		>[number] & { readonly seenAt?: number })[];
	})[];
}

export class UsageLimits {
	readonly #latest = new Map<LimitedCli, Map<string, RateLimit>>();
	/** When each window's latest reading was taken or confirmed, by `cli/window`. */
	readonly #seenAt = new Map<string, number>();

	constructor(private readonly now: () => number = Date.now) {}
	readonly #notes = new Map<LimitedCli, UsageNoteWire>();
	readonly #read = new Map<LimitedCli, UsageRead>();
	/** When a GUI Agent last moved each CLI's readout. */
	readonly #agentAt = new Map<LimitedCli, number>();
	readonly #problems = new Map<LimitedCli, UsageReaderProblem>();
	readonly #extra = new Map<LimitedCli, ExtraUsageWire>();

	/** The account's extra usage as last read, or `undefined` for none; whether the readout changed. */
	extraUsage(cli: LimitedCli, extra: ExtraUsage | undefined): boolean {
		const current = this.#extra.get(cli);
		if (extra === undefined) {
			if (current === undefined) return false;
			this.#extra.delete(cli);
			return true;
		}
		const next: ExtraUsageWire = {
			enabled: extra.enabled,
			...(extra.monthlyLimit === undefined
				? {}
				: { monthlyLimit: extra.monthlyLimit }),
			...(extra.used === undefined ? {} : { used: extra.used }),
			...(extra.utilization === undefined
				? {}
				: { utilization: extra.utilization }),
			...(extra.currency === undefined ? {} : { currency: extra.currency }),
			readAt: this.now(),
		};
		this.#extra.set(cli, next);
		return (
			current === undefined ||
			current.enabled !== next.enabled ||
			current.monthlyLimit !== next.monthlyLimit ||
			current.used !== next.used ||
			current.utilization !== next.utilization ||
			current.currency !== next.currency
		);
	}

	/**
	 * A CLI's limits were read just now, by the reader or by a GUI Agent's
	 * report that moved the readout (see the top of this file). A reader's
	 * reading also takes back its problem. Always a change: the time moved.
	 */
	read(cli: LimitedCli, by: UsageRead["by"]): void {
		const at = this.now();
		this.#read.set(cli, { at, by });
		if (by === "agent") this.#agentAt.set(cli, at);
		else this.#problems.delete(cli);
	}

	/** When a GUI Agent last moved this CLI's readout (epoch ms), if ever. */
	agentReadAt(cli: LimitedCli): number | undefined {
		return this.#agentAt.get(cli);
	}

	/** The reader's latest attempt gave nothing; whether it changed what the readout says. */
	problem(cli: LimitedCli, problem: UsageReaderProblem): boolean {
		const current = this.#problems.get(cli);
		if (current?.at === problem.at && current.text === problem.text)
			return false;
		this.#problems.set(cli, problem);
		return true;
	}

	/** The window a reading of `window` would be compared with, if any. */
	current(cli: LimitedCli, window: string): RateLimit | undefined {
		return this.#latest.get(cli)?.get(window);
	}

	/**
	 * The reader's word on a CLI besides its windows, or `undefined` to take
	 * it back; whether it changed what the readout says.
	 */
	note(cli: LimitedCli, note: UsageNoteWire | undefined): boolean {
		if (this.#notes.get(cli) === note) return false;
		if (note === undefined) this.#notes.delete(cli);
		else this.#notes.set(cli, note);
		return true;
	}

	/** Take a reading of one window; whether it changed what the readout says. */
	observe(cli: LimitedCli, reading: RateLimit): boolean {
		const windows = this.#latest.get(cli) ?? new Map<string, RateLimit>();
		this.#latest.set(cli, windows);
		const current = windows.get(reading.window);
		if (current !== undefined && !supersedes(reading, current)) return false;
		this.#seenAt.set(`${cli}/${reading.window}`, this.now());
		if (
			current !== undefined &&
			current.usedPercent === reading.usedPercent &&
			(current.resetsAt === reading.resetsAt || sameWindow(reading, current))
		) {
			return false;
		}
		windows.set(reading.window, reading);
		return true;
	}

	/**
	 * The latest complete reading of a CLI's account reported exactly these
	 * windows: drop every other (see "Which windows are shown"); whether it
	 * changed what the readout says.
	 */
	retain(cli: LimitedCli, reported: readonly string[]): boolean {
		const windows = this.#latest.get(cli);
		if (windows === undefined) return false;
		let changed = false;
		for (const window of [...windows.keys()]) {
			if (reported.includes(window)) continue;
			windows.delete(window);
			this.#seenAt.delete(`${cli}/${window}`);
			changed = true;
		}
		return changed;
	}

	/** The wire, each window with when it was last seen. */
	report(): UsageReport {
		return {
			clis: this.wire().clis.map((one) =>
				one.windows === undefined
					? one
					: {
							...one,
							windows: one.windows.map((window) => {
								const seenAt = this.#seenAt.get(`${one.cli}/${window.window}`);
								return seenAt === undefined ? window : { ...window, seenAt };
							}),
						},
			),
		};
	}

	wire(): UsageLimitsWire {
		return {
			clis: LIMITED_CLIS.map((cli) => {
				const windows = [...(this.#latest.get(cli)?.values() ?? [])];
				const note = this.#notes.get(cli);
				const read = this.#read.get(cli);
				const problem = this.#problems.get(cli);
				const extraUsage = this.#extra.get(cli);
				const besides = {
					...(note === undefined ? {} : { note }),
					...(extraUsage === undefined ? {} : { extraUsage }),
					...(read === undefined ? {} : { read }),
					...(problem === undefined ? {} : { problem }),
				};
				return windows.length === 0
					? { cli, ...besides }
					: {
							cli,
							...besides,
							windows: windows.map((reading) => ({
								window: reading.window,
								...(reading.durationMinutes === undefined
									? {}
									: { durationMinutes: reading.durationMinutes }),
								...(reading.usedPercent === undefined
									? {}
									: { usedPercent: reading.usedPercent }),
								...(reading.resetsAt === undefined
									? {}
									: { resetsAt: reading.resetsAt }),
							})),
						};
			}),
		};
	}
}

/** Two readings whose resets are within `SAME_RESET_MS`: one window. */
function sameWindow(next: RateLimit, current: RateLimit): boolean {
	return (
		next.resetsAt !== undefined &&
		current.resetsAt !== undefined &&
		Math.abs(next.resetsAt - current.resetsAt) <= SAME_RESET_MS
	);
}

export function supersedes(next: RateLimit, current: RateLimit): boolean {
	if (next.resetsAt === undefined || current.resetsAt === undefined) {
		return true;
	}
	if (!sameWindow(next, current)) {
		return next.resetsAt > current.resetsAt;
	}
	return (next.usedPercent ?? 0) >= (current.usedPercent ?? 0);
}

/**
 * Feed a conversation's events into the readout.
 *
 * `kindOf` answers which CLI an Agent runs, from the model. An Agent the
 * model no longer has is one whose row has already gone while its
 * conversation was being closed: its last word cannot be attributed, and is
 * not a limit anybody is looking at, so it is not taken. A GUI Agent of any
 * other kind is a broken rule — only Claude and Codex have a GUI — and says
 * so.
 */
export function usageLimitsListener(
	limits: UsageLimits,
	kindOf: (agentId: AgentId) => AgentProfileKind | undefined,
	publish: (wire: UsageLimitsWire) => void,
): (agentId: AgentId, revision: number, event: ConversationEvent) => void {
	return (agentId, _revision, event) => {
		if (event.type !== "usage") return;
		const readings = event.usage.rateLimits;
		if (readings === undefined || readings.length === 0) return;
		const kind = kindOf(agentId);
		if (kind === undefined) return;
		if (kind !== "claude" && kind !== "codex") {
			throw new Error(
				`a ${kind} Agent reported a rate limit, but only Claude and Codex have a GUI`,
			);
		}
		// Every window is observed, whether or not an earlier one changed.
		const changed = readings
			.map((reading) => limits.observe(kind, reading))
			.includes(true);
		if (!changed) return;
		// Moved to a newer reading: read now, by a live Agent.
		limits.read(kind, "agent");
		publish(limits.wire());
	};
}

/**
 * Feed the background readers' word into the readout (`usageReaders.ts`):
 * each window of a reading through `observe`, exactly as a GUI Agent's, so the
 * two merge by the one rule above; a window the reading does not report is
 * dropped (`retain`), since the reader's reading is complete; a reading of
 * windows takes back the
 * reader's note, and one of no plan limits is that note; every reading is a
 * read by the reader, now; and an attempt that gave nothing is its problem
 * (`problem`). A window of the reader's that the readout keeps an earlier
 * reading over is logged, now and then.
 */
export function usageReadingListener(
	limits: UsageLimits,
	publish: (wire: UsageLimitsWire) => void,
	log: (line: string) => void = (line) => {
		console.log(line);
	},
): {
	deliver(cli: LimitedCli, reading: UsageReading): void;
	note(cli: LimitedCli, note: UsageNoteWire): void;
	problem(cli: LimitedCli, problem: UsageReaderProblem): void;
} {
	/** When each window's refusal was last logged, so a held window is said now and then. */
	const refusedLogged = new Map<string, number>();
	return {
		deliver(cli, reading) {
			// A window the readout keeps over the reader's own reading is
			// logged: it is the one way a successful read shows nothing.
			if (reading.kind === "windows") {
				for (const window of reading.windows) {
					const held = limits.current(cli, window.window);
					if (held === undefined || supersedes(window, held)) continue;
					const key = `${cli}/${window.window}`;
					const now = Date.now();
					if (now - (refusedLogged.get(key) ?? -Infinity) < LOG_AGAIN_MS) {
						continue;
					}
					refusedLogged.set(key, now);
					log(
						`[devhub] usage ${cli}: kept ${describeWindow(held)} over the reader's ${describeWindow(window)}`,
					);
				}
			}
			// Every window is observed, whether or not an earlier one changed.
			// A reading is complete: a window it does not report is gone.
			if (reading.kind === "no_plan_limits") {
				limits.retain(cli, []);
				limits.note(cli, "no_plan_limits");
			} else {
				limits.retain(
					cli,
					reading.windows.map((window) => window.window),
				);
				for (const window of reading.windows) limits.observe(cli, window);
				limits.extraUsage(cli, reading.extraUsage);
				limits.note(cli, undefined);
			}
			// Read just now, whatever it said: the readout's freshness moved.
			limits.read(cli, "reader");
			publish(limits.wire());
		},
		note(cli, note) {
			if (limits.note(cli, note)) publish(limits.wire());
		},
		problem(cli, problem) {
			if (limits.problem(cli, problem)) publish(limits.wire());
		},
	};
}

/** How often a log line that keeps being true is said again. */
export const LOG_AGAIN_MS = 15 * 60_000;

/** A window as a log line says it: `5-hour 34% resets 2026-09-28T14:59:59.559Z`. */
export function describeWindow(window: RateLimit): string {
	const used =
		window.usedPercent === undefined
			? "?"
			: `${String(Math.round(window.usedPercent * 10) / 10)}%`;
	const reset =
		window.resetsAt === undefined
			? ""
			: ` resets ${new Date(window.resetsAt).toISOString()}`;
	return `${window.window} ${used}${reset}`;
}
