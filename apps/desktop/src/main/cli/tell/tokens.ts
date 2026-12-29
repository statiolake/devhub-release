/**
 * `devhub --tell usage --by agent|task|workspace|role|model [--since …]
 * [--until …] [--cache raw|weighted]`: who used how many tokens, as the Task
 * Manager's Tokens tab adds them up (`model/tokenReport.ts`). Any of those
 * flags (or `--tokens`) asks for tokens; `usage` alone is still the plan
 * limits (`usage.ts`).
 *
 * `--since`: `window` (Claude's current 5-hour window, the default), `today`,
 * `week` (Claude's weekly window), `7d`, a duration back from now (`90m`,
 * `12h`, `3d`), or a date and time (`2026-11-12`, `2026-11-12T09:00`).
 *
 * Text is a table, one row per Agent (task, …), heaviest first, its
 * subagents or Agents indented under it, and the total — every request once,
 * not the rows added up. `--json` is `TokensJson`.
 */

import { clamp } from "../../../model/clamp.js";
import { UNIT_MS } from "../../../model/interval.js";
import { typedMoment } from "../../../model/clockTime.js";
import type {
	TokenTotals,
	TokenRow,
	TokenReport,
	TokenRangeKind,
} from "../../../model/tokenUsage.js";
import { cutTo } from "../../../model/cutText.js";
import { tokenCount } from "../../../model/amounts.js";
import { namesOfMachine } from "../../../model/machineId.js";
import { machineWhere } from "../../../model/machineName.js";
import type { TokenView } from "../../../model/tokenGroupings.js";
import {
	TOKEN_FIGURES,
	type TokenFigureKey,
} from "../../../model/tokenFigures.js";
import { clockAt } from "../../orchestrator/eventWords.js";
import {
	reportText,
	type ReportText,
} from "../../../model/tokenReportWords.js";
import { modelLabel } from "../../../model/tokenPrices.js";

/** What `--since` said, before it is resolved against now. */
export type TokenSince =
	| { readonly range: Exclude<TokenRangeKind, "custom"> }
	| { readonly agoMs: number }
	| { readonly at: number };

const NAMED: Readonly<Record<string, Exclude<TokenRangeKind, "custom">>> = {
	window: "window5h",
	"5h-window": "window5h",
	"5-hour": "window5h",
	today: "today",
	week: "week",
	"7d": "days7",
};

/** `--since`'s value, or undefined: not one. */
export function parseSince(value: string): TokenSince | undefined {
	const named = NAMED[value.toLowerCase()];
	if (named !== undefined) return { range: named };
	const ago = /^(\d+(?:\.\d+)?)(m|h|d)$/u.exec(value);
	if (ago) {
		const unit = UNIT_MS[ago[2] as "m" | "h" | "d"];
		return { agoMs: Number(ago[1]) * unit };
	}
	const at = typedMoment(value);
	return at === undefined ? undefined : { at };
}

/** A row as `--json` writes it: its words said. */
export type TokenRowJson = Omit<TokenRow, "label" | "detail" | "children"> & {
	readonly label: string;
	readonly detail?: string;
	readonly children: readonly TokenRowJson[];
};

export type TokensJson = Omit<TokenReport, "range" | "rows"> & {
	readonly range: Omit<TokenReport["range"], "source"> & {
		/** "5-hour window", "Today", … */
		readonly label: string;
		readonly source: string;
	};
	readonly rows: readonly TokenRowJson[];
	readonly schema: 1;
	/** The view the text was in: what `--cache` said. */
	readonly cache: TokenView;
	readonly rangeIso: { readonly from: string; readonly to: string };
	/** Always: the cost is an estimate at list price. */
	readonly costNote: string;
};

const english = (text: ReportText | readonly ReportText[]) =>
	reportText(text, "en");

const rowJson = ({ detail, ...row }: TokenRow): TokenRowJson => ({
	...row,
	label: english(row.label),
	...(detail === undefined ? {} : { detail: english(detail) }),
	children: row.children.map(rowJson),
});

export const COST_NOTE =
	"Estimated at Anthropic's API list price; a Claude plan is not billed this, its 5-hour and weekly windows are what limit it.";

export function tokensJson(report: TokenReport, cache: TokenView): TokensJson {
	return {
		schema: 1,
		cache,
		rangeIso: {
			from: new Date(report.range.from).toISOString(),
			to: new Date(report.range.to).toISOString(),
		},
		costNote: COST_NOTE,
		...report,
		range: {
			...report.range,
			label: english({ word: report.range.kind }),
			source: english(report.range.source),
		},
		rows: report.rows.map(rowJson),
	};
}

const HEADS: Readonly<Record<TokenFigureKey, string>> = {
	input: "input",
	cacheRead: "cache read",
	cacheWrite: "cache write",
	output: "output",
	total: "total",
	weightedInput: "weighted in",
	hitRate: "hit rate",
	cost: "est. cost",
};

function nameOf(row: TokenRow): string {
	const models =
		row.models.length > 0 ? ` [${row.models.map(modelLabel).join(", ")}]` : "";
	return `${english(row.label)}${row.detail === undefined ? "" : ` (${english(row.detail)})`}${row.kind === "agent" ? models : ""}`;
}

/** The report as a table. */
export function tokensText(
	report: TokenReport,
	cache: TokenView,
	now: number,
): string {
	const columns = TOKEN_FIGURES[cache];
	const cellsOf = (totals: TokenTotals) =>
		columns.map((one) => one.text(totals, "no price"));
	const sorted = (rows: readonly TokenRow[]) =>
		cache === "weighted"
			? [...rows].sort((a, b) => b.totals.cost - a.totals.cost)
			: rows;
	const lines: [string, string[]][] = [];
	for (const row of sorted(report.rows)) {
		lines.push([nameOf(row), cellsOf(row.totals)]);
		for (const child of sorted(row.children))
			lines.push([`  ${nameOf(child)}`, cellsOf(child.totals)]);
	}
	lines.push(["Total", cellsOf(report.totals)]);
	const width = clamp(Math.max(...lines.map(([name]) => name.length)), 4, 56);
	const cut = (name: string) => cutTo(name, width);
	const widths = columns.map((one, index) =>
		Math.max(
			HEADS[one.key].length,
			...lines.map(([, cells]) => cells[index]!.length),
		),
	);
	const format = (name: string, cells: readonly string[]) =>
		[
			cut(name).padEnd(width),
			...cells.map((cell, index) => cell.padStart(widths[index]!)),
		].join("  ");
	const head = `Tokens · ${english({ word: report.range.kind })} ${clockAt(report.range.from, now)}–${clockAt(report.range.to, now)} (${english(report.range.source)}${report.range.resetsAt === undefined ? "" : `, resets ${clockAt(report.range.resetsAt, now)}`}) · by ${report.by} · ${cache === "raw" ? "without cache weighting" : "cache-aware"}`;
	const notes = [
		...(report.rows.length === 0 ? ["No requests in this range."] : []),
		...(cache === "weighted"
			? [
					`${COST_NOTE} Prices of ${report.prices.asOf}.`,
					...(report.totals.unpricedTokens > 0
						? [
								`${tokenCount(report.totals.unpricedTokens)} tokens on models with no pinned price (${report.totals.unpricedModels.join(", ")}) are not in the weighted input or the cost: a figure with a "+" is without them.`,
							]
						: []),
				]
			: []),
		...(report.overlapping
			? [
					"An agent bound to two tasks at once counts toward both: the rows add up to more than the total.",
				]
			: []),
		...report.sources.flatMap((source) => [
			...(source.problem === undefined
				? []
				: [
						`${source.cli}${machineWhere(namesOfMachine(source.machine))} (${source.root}) could not be read: ${source.problem}`,
					]),
			...(source.catchingUp === true
				? [
						`${source.cli}${machineWhere(namesOfMachine(source.machine))}: still reading older transcripts; the figures will grow.`,
					]
				: []),
		]),
	];
	return [
		head,
		format(
			"",
			columns.map((one) => HEADS[one.key]),
		),
		...lines.map(([name, cells]) => format(name, cells)),
		...notes,
	].join("\n");
}
