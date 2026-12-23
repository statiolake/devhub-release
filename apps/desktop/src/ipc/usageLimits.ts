/** How much of each CLI's rate limits is used, as the pages and main say it. */

import type { SpendUnread } from "../model/tokenReport.js";
import type { CliLimits } from "../model/usageClis.js";
import type { KeyRemedyWire } from "./appShell.js";
import { family, state } from "./calls.js";

/**
 * Every CLI with plan limits (`CliLimits`): Claude and Codex always,
 * Antigravity once its reader has said anything.
 */
export interface UsageLimitsWire {
	readonly clis: readonly (CliLimits & {
		/** Claude only, while `[claude] api_switch` is on: the Usage popup's API part (`main/agent/apiUsageLine.ts`). */
		readonly api?: ApiUsageLineWire;
	})[];
}

/**
 * The API part of the Usage popup's Claude section, by the hard monthly limit
 * `[claude] api_monthly_limit_usd` (`docs/claude-billing.md`). Sent only while
 * `[claude] api_switch` is on. Figures and fixed words only, never a key.
 */
export type ApiUsageLineWire =
	/** No API key can be read, and what the person does about it. */
	| ({ readonly kind: "no-api-key" } & KeyRemedyWire)
	/** The limit is $0, a limit reached: DevHub never runs Claude on the API. */
	| { readonly kind: "limit-zero" }
	/**
	 * The API refused a request for want of credit (at `at`): unusable until
	 * the month rolls over, a request succeeds again, or the re-check time.
	 */
	| { readonly kind: "credit-exhausted"; readonly at: number }
	/**
	 * DevHub's tracked spend this month against the limit: only DevHub's own
	 * use of the key, so an estimate (drawn hatched, `~`). The spend is what
	 * counts against the limit (`ApiCreditWire.countedUsd`): requests on
	 * `unpricedModels`, which have no pinned price, are in it at the dearest.
	 */
	| {
			readonly kind: "spend";
			readonly spendUsd: number;
			readonly limitUsd: number;
			readonly unpricedModels?: readonly string[];
			/** It is so far: not all of it is read, and the API is not used until it is. */
			readonly unread?: SpendUnread;
	  };

/** The readout. */
export const USAGE_LIMIT_CALLS = family("usageLimits", {
	onUsageLimits: state<UsageLimitsWire>({ phone: "hears" }),
});
