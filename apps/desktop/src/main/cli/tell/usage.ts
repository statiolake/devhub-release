/**
 * `devhub --tell usage`: each CLI's plan limits, as the Sidebar's readout has
 * them (`main/shell/usageLimits.ts`), with how old they are. It only reads
 * the readout: what the background readers (`usageReaders.ts`) and the GUI
 * Agents last said. It never makes a read of its own.
 *
 * Text is one line per CLI:
 *
 *     claude: 5-hour 16% resets 19:20, 7-day 39% resets 11-08 10:00 · read 14:02 by an Agent (2m ago)
 *     codex: no plan limits · read 14:01 (3m ago)
 *
 * Claude's line also carries the plan's extra usage this month, from its
 * usage endpoint, when the account has it:
 * `extra usage $12.40 / $100.00 ($87.60 left)`.
 *
 * `--json` is `UsageJson`: every field always there, `null` for what is not
 * known.
 */

import { agoWords } from "../../../model/clockTime.js";
import type { ReadExtraUsage } from "../../../model/usageClis.js";
import { extraUsageRemaining } from "../../../model/usage.js";
import type { UsageReport } from "../../shell/usageLimits.js";
import { clockAt, excerpt } from "../../orchestrator/eventWords.js";

export interface UsageWindowJson {
	/** `5-hour`, `7-day`, or the CLI's own name for it. */
	readonly window: string;
	readonly durationMinutes: number | null;
	/** 0–100, as last read. */
	readonly usedPercent: number | null;
	/** ISO 8601. */
	readonly resetsAt: string | null;
	/** Its reset has passed: the window has started again since this reading. */
	readonly reset: boolean;
	/** When this reading was last taken or confirmed (ISO 8601). */
	readonly seenAt: string | null;
	readonly ageSeconds: number | null;
}

export interface UsageCliJson {
	/** `claude`, `codex`, `antigravity` (listed once read). */
	readonly cli: string;
	/**
	 * `limits`: the sign-in has plan limits (its windows are below);
	 * `no_plan_limits`: an API key, Bedrock; null: not known.
	 */
	readonly plan: "limits" | "no_plan_limits" | null;
	readonly windows: readonly UsageWindowJson[];
	/** When the limits were last read (ISO 8601): by DevHub's reader, or a live GUI Agent's report. */
	readonly lastReadAt: string | null;
	/** What read them then: `reader` or `agent`; null: nothing yet. */
	readonly lastReadBy: "reader" | "agent" | null;
	/** Since the newest of `lastReadAt` and the windows' `seenAt`. */
	readonly ageSeconds: number | null;
	/** The reader's latest attempt, when that gave nothing: when, and why. */
	readonly problem: { readonly at: string; readonly text: string } | null;
	/** `no_plan_limits`, or `cli_not_found`: the command is not on this machine. */
	readonly note: "no_plan_limits" | "cli_not_found" | null;
	/** Claude's extra usage this month (minor units of `currency`); null: none said. */
	readonly extraUsage: {
		readonly enabled: boolean;
		readonly monthlyLimit: number | null;
		readonly used: number | null;
		readonly remaining: number | null;
		readonly currency: string;
		readonly readAt: string;
	} | null;
}

export interface UsageJson {
	readonly schema: 1;
	/** When this answer was made (ISO 8601). */
	readonly at: string;
	readonly clis: readonly UsageCliJson[];
	/**
	 * `[claude] api_switch` on: whether its API key is registered, or why that
	 * cannot be told (`unread`); null: the switch is off, or it is not known yet.
	 */
	readonly claudeApiKey:
		| { readonly registered: boolean }
		| { readonly unread: string }
		| null;
}

const iso = (ms: number | undefined): string | null =>
	ms === undefined ? null : new Date(ms).toISOString();

const age = (ms: number | undefined, now: number): number | null =>
	ms === undefined ? null : Math.max(0, Math.round((now - ms) / 1000));

function percent(used: number | undefined): string {
	return used === undefined ? "?%" : `${String(Math.round(used))}%`;
}

export function usageJson(report: UsageReport, now: number): UsageJson {
	return {
		schema: 1,
		at: new Date(now).toISOString(),
		claudeApiKey:
			report.claudeApiKey === undefined
				? null
				: typeof report.claudeApiKey === "object"
					? { unread: report.claudeApiKey.unread }
					: { registered: report.claudeApiKey === "registered" },
		clis: report.clis.map((one) => {
			const windows = one.windows ?? [];
			const newest = Math.max(
				one.read?.at ?? -Infinity,
				...windows.map((window) => window.seenAt ?? -Infinity),
			);
			return {
				cli: one.cli,
				plan:
					windows.length > 0
						? "limits"
						: one.note === "no_plan_limits"
							? "no_plan_limits"
							: null,
				windows: windows.map((window) => ({
					window: window.window,
					durationMinutes: window.durationMinutes ?? null,
					usedPercent: window.usedPercent ?? null,
					resetsAt: iso(window.resetsAt),
					reset: window.resetsAt !== undefined && window.resetsAt <= now,
					seenAt: iso(window.seenAt),
					ageSeconds: age(window.seenAt, now),
				})),
				lastReadAt: iso(one.read?.at),
				lastReadBy: one.read?.by ?? null,
				ageSeconds: Number.isFinite(newest) ? age(newest, now) : null,
				problem:
					one.problem === undefined
						? null
						: {
								at: new Date(one.problem.at).toISOString(),
								text: one.problem.text,
							},
				note: one.note ?? null,
				extraUsage:
					one.extraUsage === undefined
						? null
						: {
								enabled: one.extraUsage.enabled,
								monthlyLimit: one.extraUsage.monthlyLimit ?? null,
								used: one.extraUsage.used ?? null,
								remaining: extraUsageRemaining(one.extraUsage) ?? null,
								currency: one.extraUsage.currency ?? "USD",
								readAt: new Date(one.extraUsage.readAt).toISOString(),
							},
			};
		}),
	};
}

/** Minor units as money: `$12.40`, or `12.40 EUR`. */
function money(minor: number, currency: string | undefined): string {
	const amount = (minor / 100).toFixed(2);
	return (currency ?? "USD") === "USD"
		? `$${amount}`
		: `${amount} ${currency!}`;
}

/** `extra usage $12.40 / $100.00 ($87.60 left)`, `extra usage off ($0.00 used)`. */
function extraText(extra: ReadExtraUsage): string {
	const used =
		extra.used === undefined ? "?" : money(extra.used, extra.currency);
	if (!extra.enabled)
		return `extra usage off or used up (${used} used this month)`;
	if (extra.monthlyLimit === undefined)
		return `extra usage ${used} this month (no limit)`;
	const left = extraUsageRemaining(extra);
	return `extra usage ${used} / ${money(extra.monthlyLimit, extra.currency)}${left === undefined ? "" : ` (${money(left, extra.currency)} left)`}`;
}

/** One line per CLI. */
export function usageText(report: UsageReport, now: number): string {
	const lines = report.clis.map((one) => {
		const windows = (one.windows ?? []).map((window) =>
			window.resetsAt !== undefined && window.resetsAt <= now
				? `${window.window} reset ${clockAt(window.resetsAt, now)} (was ${percent(window.usedPercent)})`
				: `${window.window} ${percent(window.usedPercent)}${
						window.resetsAt === undefined
							? ""
							: ` resets ${clockAt(window.resetsAt, now)}`
					}`,
		);
		const what =
			windows.length > 0
				? windows.join(", ")
				: one.note === "no_plan_limits"
					? "no plan limits"
					: one.note === "cli_not_found"
						? "not read: its command is not on this machine"
						: "not known yet";
		const read = one.read;
		const parts = [
			`${one.cli}: ${what}`,
			...(one.extraUsage === undefined ? [] : [extraText(one.extraUsage)]),
			...(read === undefined
				? one.note === "cli_not_found"
					? []
					: ["never read"]
				: [
						`read ${clockAt(read.at, now)}${read.by === "agent" ? " by an Agent" : ""} (${agoWords(now - read.at, "en")})`,
					]),
			...(one.problem === undefined
				? []
				: [`last attempt: ${excerpt(one.problem.text, 160)}`]),
		];
		return parts.join(" · ");
	});
	const key = report.claudeApiKey;
	if (key !== undefined)
		lines.push(
			`claude API key: ${
				key === "registered"
					? key
					: `${key === "missing" ? "not registered" : `cannot be read: ${key.unread}`} (the API switch stays on the subscription)`
			}`,
		);
	return lines.join("\n");
}
