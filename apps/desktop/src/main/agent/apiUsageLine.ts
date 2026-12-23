/**
 * The API part of the Usage popup's Claude section (`ApiUsageLineWire`):
 * DevHub's tracked API spend this month against the hard limit
 * (`[claude] api_monthly_limit_usd`), or why the API is not used, with what to
 * do about a key that cannot be had. Only while `[claude] api_switch` is on.
 * Never a key: fixed words, the spend, the limit, and why a key could not be
 * read.
 */

import type { KeyStateWire } from "../../ipc/appShell.js";
import type { ApiUsageLineWire } from "../../ipc/usageLimits.js";
import type { ApiCreditWire } from "../../ipc/tokenUsage.js";
import { keyRemedy, type ApiKeySource } from "./apiKeySource.js";

export interface ApiLineFacts {
	/** `[claude] api_switch`: off, there is no API part at all. */
	readonly apiSwitch: boolean;
	/** What is known of the API key (`KeyProbe`): undefined, none named, or nothing yet. */
	readonly key: KeyStateWire | undefined;
	/** The first of `[claude] api_keys`: undefined, none listed. */
	readonly apiKey: ApiKeySource | undefined;
	readonly limitUsd: number;
	readonly credit: ApiCreditWire;
}

export function apiUsageLine(
	facts: ApiLineFacts,
): ApiUsageLineWire | undefined {
	if (!facts.apiSwitch) return undefined;
	if (facts.key !== "registered") {
		const remedy = keyRemedy(facts.apiKey, facts.key);
		// Not known yet: drawn once it is.
		return remedy === undefined ? undefined : { kind: "no-api-key", ...remedy };
	}
	if (!(facts.limitUsd > 0)) return { kind: "limit-zero" };
	if (facts.credit.exhausted !== undefined)
		return { kind: "credit-exhausted", at: facts.credit.exhausted.at };
	const { countedUsd, unpricedModels, unread } = facts.credit;
	return {
		kind: "spend",
		spendUsd: countedUsd,
		limitUsd: facts.limitUsd,
		...(unpricedModels === undefined ? {} : { unpricedModels }),
		...(unread === undefined ? {} : { unread }),
	};
}
