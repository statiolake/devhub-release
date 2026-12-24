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
import { apiBar } from "./apiBar.js";
import type { ApiKeySource } from "./apiKeySource.js";
import { apiAllowance } from "./apiSpend.js";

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
	const { credit, limitUsd } = facts;
	const bar = apiBar({
		enabled: facts.apiSwitch,
		source: facts.apiKey,
		key: facts.key,
		allowance: apiAllowance(limitUsd, credit),
	});
	switch (bar?.kind) {
		// A key not known of yet is drawn once it is.
		case "off":
		case "key-unknown":
			return undefined;
		case "no-key":
		case "key-missing":
		case "key-unread":
			return { kind: "no-api-key", ...bar.remedy };
		case "limit":
			if (bar.limit === "limit-zero") return { kind: "limit-zero" };
			if (bar.limit === "credit" && credit.exhausted !== undefined)
				return { kind: "credit-exhausted", at: credit.exhausted.at };
	}
	// The spend itself says whether it is at the limit, or not whole.
	const { countedUsd, unpricedModels, unread } = credit;
	return {
		kind: "spend",
		spendUsd: countedUsd,
		limitUsd,
		...(unpricedModels === undefined ? {} : { unpricedModels }),
		...(unread === undefined ? {} : { unread }),
	};
}
