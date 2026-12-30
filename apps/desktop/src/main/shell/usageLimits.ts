/**
 * How much of Claude's, Codex's and Antigravity's rate limits is used, app-wide
 * (`docs/agent-gui.md`, "Usage limits in the Sidebar"): the readings of
 * DevHub's own readers (`usageReaders.ts`) and of the running GUI Agents,
 * merged.
 *
 * A limit belongs to the account, not to whoever read it, so every reading of
 * one account is of the same limits. The readout is of the account the readers
 * read, and a Claude Agent on another is not taken into it
 * (`AgentBilling.reported`).
 */

import type { UsageReadersDeps } from "./usageReaders.js";
import type { KeyState } from "../../model/apiKey.js";
import { isDeepStrictEqual } from "node:util";
import type { UsageLimitsWire } from "../../ipc/usageLimits.js";
import type { ConversationEvent } from "../../model/conversation.js";
import {
	sameWindow,
	supersedes,
	type ExtraUsage,
	type UsageWindow,
} from "../../model/usage.js";
import type { AgentId } from "../../model/ids.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import {
	type CliLimits,
	LIMITED_CLIS,
	type LimitedCli,
	limitedCliOf,
	type ReadExtraUsage,
	type SeenCliLimits,
} from "../../model/usageClis.js";
import type { UsageReadout } from "./usageReadout.js";

/** Listed even before anything has been said of them. */
const LISTED_ALWAYS: readonly LimitedCli[] = ["claude", "codex"];

export type UsageNote = NonNullable<CliLimits["note"]>;
export type UsageProblem = NonNullable<CliLimits["problem"]>;

/**
 * What `devhub --tell usage` says. `seenAt`: when the window's reading was last
 * taken or confirmed (epoch ms).
 */
export interface UsageReport {
	/**
	 * `[claude] api_switch` on: what is known of its API key, never the key.
	 * Absent: the switch is off, or nothing is known yet.
	 */
	readonly claudeApiKey?: KeyState;
	readonly clis: readonly SeenCliLimits[];
}

export class UsageLimits {
	readonly #latest = new Map<LimitedCli, Map<string, UsageWindow>>();
	/** By `cli/window`. */
	readonly #seenAt = new Map<string, number>();

	constructor(readonly now: () => number = Date.now) {}
	readonly #notes = new Map<LimitedCli, UsageNote>();
	readonly #read = new Map<LimitedCli, NonNullable<CliLimits["read"]>>();
	/** When an Agent's report last moved each CLI's readout. */
	readonly #agentAt = new Map<LimitedCli, number>();
	readonly #problems = new Map<LimitedCli, UsageProblem>();
	readonly #extra = new Map<LimitedCli, ReadExtraUsage>();

	/**
	 * Whether the readout changed, as `note`, `problem`, `observe` and `retain`
	 * answer too.
	 */
	extraUsage(cli: LimitedCli, extra: ExtraUsage | undefined): boolean {
		const current = this.#extra.get(cli);
		if (extra === undefined) {
			if (current === undefined) return false;
			this.#extra.delete(cli);
			return true;
		}
		this.#extra.set(cli, { ...extra, readAt: this.now() });
		if (current === undefined) return true;
		const { readAt: _, ...known } = current;
		return !isDeepStrictEqual(known, extra);
	}

	/**
	 * The limits were read just now, by the reader or by a report that moved the
	 * readout. A reader's reading also takes back its problem.
	 */
	read(cli: LimitedCli, by: NonNullable<CliLimits["read"]>["by"]): void {
		const at = this.now();
		this.#read.set(cli, { at, by });
		if (by === "agent") this.#agentAt.set(cli, at);
		else this.#problems.delete(cli);
	}

	agentReadAt(cli: LimitedCli): number | undefined {
		return this.#agentAt.get(cli);
	}

	problem(cli: LimitedCli, problem: UsageProblem): boolean {
		const current = this.#problems.get(cli);
		if (current?.at === problem.at && current.text === problem.text)
			return false;
		this.#problems.set(cli, problem);
		return true;
	}

	current(cli: LimitedCli, window: string): UsageWindow | undefined {
		return this.#latest.get(cli)?.get(window);
	}

	/** `undefined` takes the note back. */
	note(cli: LimitedCli, note: UsageNote | undefined): boolean {
		if (this.#notes.get(cli) === note) return false;
		if (note === undefined) this.#notes.delete(cli);
		else this.#notes.set(cli, note);
		return true;
	}

	observe(cli: LimitedCli, reading: UsageWindow): boolean {
		const windows = this.#latest.get(cli) ?? new Map<string, UsageWindow>();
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
	 * The reader's reading is of every window the plan has, so one it leaves out
	 * is one the plan no longer has (a five-hour limit gone after a change of
	 * plan).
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

	report(): UsageReport {
		return {
			clis: this.clis().map((one) =>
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

	clis(): readonly CliLimits[] {
		return LIMITED_CLIS.flatMap((cli) => {
			const windows = [...(this.#latest.get(cli)?.values() ?? [])];
			const note = this.#notes.get(cli);
			const read = this.#read.get(cli);
			const problem = this.#problems.get(cli);
			const extraUsage = this.#extra.get(cli);
			if (
				!LISTED_ALWAYS.includes(cli) &&
				windows.length === 0 &&
				note === undefined &&
				read === undefined &&
				problem === undefined
			)
				return [];
			const besides = {
				...(note === undefined ? {} : { note }),
				...(extraUsage === undefined ? {} : { extraUsage }),
				...(read === undefined ? {} : { read }),
				...(problem === undefined ? {} : { problem }),
			};
			return windows.length === 0
				? [{ cli, ...besides }]
				: [
						{
							cli,
							...besides,
							windows,
						},
					];
		});
	}

	of(cli: LimitedCli): UsageReport["clis"][number] | undefined {
		return this.report().clis.find((one) => one.cli === cli);
	}

	wire(): UsageLimitsWire {
		return { clis: this.clis() };
	}
}

/**
 * An Agent the model no longer has is one whose row has already gone while its
 * conversation was being closed: its last word is not taken.
 *
 * `drawn`: whether the report is of the account the readout is of. Another
 * account's says nothing of its windows.
 */
export function usageLimitsListener(
	limits: UsageLimits,
	kindOf: (agentId: AgentId) => AgentProfileKind | undefined,
	publish: UsageReadout["changed"],
	drawn: (agentId: AgentId, readings: readonly UsageWindow[]) => boolean = () =>
		true,
): (agentId: AgentId, revision: number, event: ConversationEvent) => void {
	return (agentId, _revision, event) => {
		if (event.kind !== "usage") return;
		const readings = event.usage.rateLimits;
		if (readings === undefined || readings.length === 0) return;
		const kind = kindOf(agentId);
		if (kind === undefined) return;
		const cli = limitedCliOf(kind);
		if (cli === undefined) {
			throw new Error(
				`a ${kind} Agent reported a rate limit, but DevHub keeps none for that kind`,
			);
		}
		if (!drawn(agentId, readings)) return;
		// Every one is observed: `some` would stop at the first that changed.
		const changed = readings
			.map((reading) => limits.observe(cli, reading))
			.includes(true);
		if (!changed) return;
		// A report that moved nothing proves nothing about now (docs/agent-gui.md,
		// "Usage limits in the Sidebar").
		limits.read(cli, "agent");
		publish(limits.wire());
	};
}

export function usageReadingListener(
	limits: UsageLimits,
	publish: UsageReadout["changed"],
	log: (line: string) => void = (line) => {
		console.log(line);
	},
): Pick<UsageReadersDeps, "deliver" | "note" | "problem"> {
	/** When each kept window was last logged. */
	const refusedLogged = new Map<string, number>();
	return {
		deliver(cli, reading) {
			// It is the one way a successful read shows nothing.
			if (reading.kind === "windows") {
				for (const window of reading.windows) {
					const held = limits.current(cli, window.window);
					if (held === undefined || supersedes(window, held)) continue;
					const key = `${cli}/${window.window}`;
					const now = limits.now();
					if (now - (refusedLogged.get(key) ?? -Infinity) < LOG_AGAIN_MS) {
						continue;
					}
					refusedLogged.set(key, now);
					log(
						`[devhub] usage ${cli}: kept ${describeWindow(held)} over the reader's ${describeWindow(window)}`,
					);
				}
			}
			if (reading.kind === "no_plan_limits") {
				limits.retain(cli, []);
				limits.extraUsage(cli, undefined);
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

export const LOG_AGAIN_MS = 15 * 60_000;

/** `5-hour 34% resets 2026-09-28T14:59:59.559Z`. */
export function describeWindow(window: UsageWindow): string {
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
