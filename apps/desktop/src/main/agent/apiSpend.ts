/**
 * This month's Anthropic API spend, for the Task Manager (`ApiCreditWire`).
 *
 * What Anthropic offers, as of this writing (platform.claude.com, "Usage and
 * Cost Analytics API" and the legacy "Usage and Cost API"): no endpoint for
 * the Console's prepaid credit balance. There is the organization's cost by
 * day — `GET /v1/organizations/analytics/cost` (beta
 * `analytics-usage-cost-2026-08-24`), and the legacy
 * `GET /v1/organizations/cost_report` — read only with an Admin API key
 * (`sk-ant-admin…`), with `amount` as a decimal string in cents, after
 * discounts and before credits, landing hours late. So DevHub shows "API spend
 * this month", and the hard limit `[claude] api_monthly_limit_usd` less it,
 * and says which it is. It is never called a balance.
 *
 * The Admin key is read from the source `[claude]` names (DevHub's secret
 * store, or an environment variable of DevHub's) at each reading, used for that request
 * only and never kept, logged or sent to a page.
 */

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import type { ApiCreditWire } from "../../ipc/tokenUsage.js";
import { startOfMonthUtc } from "../../model/tokenReport.js";
import { describeSource, type ApiKeySource } from "./apiKeySource.js";

export const ANALYTICS_COST_URL =
	"https://api.anthropic.com/v1/organizations/analytics/cost";
export const LEGACY_COST_URL =
	"https://api.anthropic.com/v1/organizations/cost_report";
const ANALYTICS_BETA = "analytics-usage-cost-2026-08-24";

/** The data lands hours late: reading more often than this tells nothing new. */
export const SPEND_REFRESH_MS = 15 * 60 * 1000;

/** Read a secret from its source; undefined: not there. */
export type SecretReader = (
	source: ApiKeySource,
) => Promise<string | undefined>;

export const readSecret: SecretReader = async (source) => {
	switch (source.kind) {
		case "env": {
			const value = process.env[source.name];
			return value === undefined || value === "" ? undefined : value;
		}
		case "file": {
			// The same checks as the store's own reader: 0600, or refused.
			const stat = await fs.stat(source.path).catch(() => undefined);
			if (stat === undefined || (stat.mode & 0o077) !== 0) return undefined;
			const value = (await fs.readFile(source.path, "utf8")).trim();
			return value === "" ? undefined : value;
		}
		case "keychain":
			return new Promise((resolve) => {
				execFile(
					"/usr/bin/security",
					["find-generic-password", "-s", source.service, "-w"],
					{ timeout: 10_000 },
					(error, stdout) => {
						const value = String(stdout).trim();
						resolve(error !== null || value === "" ? undefined : value);
					},
				);
			});
	}
};

/** Every `amount` under `value`, in cents (the reports' unit). */
export function sumAmounts(value: unknown): number {
	if (Array.isArray(value))
		return value.reduce<number>((sum, one) => sum + sumAmounts(one), 0);
	if (typeof value !== "object" || value === null) return 0;
	let sum = 0;
	for (const [key, inner] of Object.entries(value)) {
		if (key === "amount") {
			const cents =
				typeof inner === "string"
					? Number(inner)
					: typeof inner === "number"
						? inner
						: typeof inner === "object" && inner !== null && "value" in inner
							? Number((inner as { value: unknown }).value)
							: Number.NaN;
			if (Number.isFinite(cents)) sum += cents;
		} else if (key !== "list_amount") sum += sumAmounts(inner);
	}
	return sum;
}

interface CostPage {
	readonly data?: unknown;
	readonly has_more?: boolean;
	readonly next_page?: string | null;
	readonly data_refreshed_at?: string | null;
}

export interface SpendOptions {
	readonly source: () => ApiKeySource | undefined;
	readonly limit: () => number;
	/** A reading landed: whatever shows it redraws. */
	readonly changed?: () => void;
	readonly read?: SecretReader;
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
}

/** The month's spend, read at most every `SPEND_REFRESH_MS`, last reading kept. */
export class ApiSpend {
	readonly #options: SpendOptions;
	#last: ApiCreditWire | undefined;
	#readAt = 0;
	#reading: Promise<void> | undefined;

	constructor(options: SpendOptions) {
		this.#options = options;
	}

	/** What is known now; a reading is started when the last is stale. */
	current(): ApiCreditWire {
		const now = (this.#options.now ?? Date.now)();
		if (now - this.#readAt >= SPEND_REFRESH_MS) void this.refresh();
		const limit = this.#options.limit();
		const last = this.#last;
		if (last === undefined)
			return {
				kind: "unavailable",
				why:
					this.#options.source() === undefined
						? "no Admin API key is named ([claude] admin_key_secret or admin_key_env)"
						: "not read yet",
				limitUsd: limit,
			};
		return withLimit(last, limit);
	}

	/** Read the spend now (one reading at a time). */
	refresh(): Promise<void> {
		this.#reading ??= this.#read().finally(() => {
			this.#reading = undefined;
			this.#options.changed?.();
		});
		return this.#reading;
	}

	async #read(): Promise<void> {
		const now = (this.#options.now ?? Date.now)();
		this.#readAt = now;
		const source = this.#options.source();
		if (source === undefined) {
			this.#last = undefined;
			return;
		}
		const key = await (this.#options.read ?? readSecret)(source);
		if (key === undefined) {
			this.#last = {
				kind: "unavailable",
				why: `the Admin API key could not be read from ${describeSource(source)}`,
			};
			return;
		}
		try {
			this.#last = await monthSpend(this.#options.fetch ?? fetch, key, now);
		} catch (error: unknown) {
			const why = error instanceof Error ? error.message : String(error);
			this.#options.log?.(
				`[api-spend] the cost report could not be read: ${why}`,
			);
			this.#last = { kind: "unavailable", why };
		}
	}
}

function withLimit(credit: ApiCreditWire, limit: number): ApiCreditWire {
	if (credit.kind === "unavailable") return { ...credit, limitUsd: limit };
	return { ...credit, limitUsd: limit, remainingUsd: limit - credit.spendUsd };
}

/**
 * Whether the API backend may be chosen now, by the hard monthly limit
 * (`[claude] api_monthly_limit_usd`): never at a limit of 0; never while this
 * month's spend is unknown, since a hard limit cannot be kept without it;
 * never once the spend reaches it. `blocked` says why, for a notice and the log.
 */
export type ApiAllowance =
	| { readonly allowed: true }
	| {
			readonly allowed: false;
			readonly why: "limit-zero" | "unknown" | "reached";
			readonly blocked: string;
	  };

export function apiAllowance(
	limit: number,
	credit: ApiCreditWire,
): ApiAllowance {
	if (!(limit > 0))
		return {
			allowed: false,
			why: "limit-zero",
			blocked: "the monthly API limit is $0 ([claude] api_monthly_limit_usd)",
		};
	if (credit.kind !== "spend")
		return {
			allowed: false,
			why: "unknown",
			blocked: `this month's API spend is unknown (${spendProblem(credit.why)}), so the monthly limit cannot be kept`,
		};
	if (credit.spendUsd >= limit)
		return {
			allowed: false,
			why: "reached",
			blocked: `this month's API spend reached the monthly limit of $${limit.toFixed(2)}`,
		};
	return { allowed: true };
}

/**
 * A short reason for an unknown spend, from fixed words only (never the key,
 * never a response body): what the Usage widget shows in brackets.
 */
export function spendProblem(why: string): string {
	if (/no Admin API key is named|could not be read from/.test(why))
		return "Register Admin Key";
	if (/HTTP (401|403)\b/.test(why)) return "Admin key refused";
	if (/HTTP 429\b/.test(why)) return "rate limited";
	if (/HTTP \d+/.test(why)) return "cost report failed";
	if (why === "not read yet") return "not read yet";
	return "cost report unreachable";
}

/**
 * The organization's spend from the start of `now`'s month (UTC): the
 * analytics endpoint, or the legacy cost report where it is refused.
 */
export async function monthSpend(
	fetcher: typeof fetch,
	key: string,
	now: number,
): Promise<ApiCreditWire> {
	const from = new Date(startOfMonthUtc(now)).toISOString();
	const headers = {
		"x-api-key": key,
		"anthropic-version": "2023-06-01",
	};
	const pages = async (
		url: (page: string | undefined) => string,
		extra: Record<string, string>,
	) => {
		let cents = 0;
		let through: number | undefined;
		let page: string | undefined;
		for (let tries = 0; tries < 50; tries += 1) {
			const response = await fetcher(url(page), {
				headers: { ...headers, ...extra },
			});
			if (!response.ok)
				throw new Error(
					`the cost report answered HTTP ${String(response.status)}`,
				);
			const body = (await response.json()) as CostPage;
			cents += sumAmounts(body.data);
			if (typeof body.data_refreshed_at === "string")
				through = Date.parse(body.data_refreshed_at);
			if (body.has_more !== true || !body.next_page) break;
			page = body.next_page;
		}
		return { cents, through };
	};
	let read: { cents: number; through: number | undefined };
	try {
		read = await pages(
			(page) =>
				`${ANALYTICS_COST_URL}?starting_at=${encodeURIComponent(from)}&limit=1000${page === undefined ? "" : `&page=${encodeURIComponent(page)}`}`,
			{ "anthropic-beta": ANALYTICS_BETA },
		);
	} catch {
		read = await pages(
			(page) =>
				`${LEGACY_COST_URL}?starting_at=${encodeURIComponent(from)}&bucket_width=1d&limit=31${page === undefined ? "" : `&page=${encodeURIComponent(page)}`}`,
			{},
		);
	}
	return {
		kind: "spend",
		spendUsd: read.cents / 100,
		...(read.through === undefined || Number.isNaN(read.through)
			? {}
			: { through: read.through }),
		readAt: now,
	};
}
