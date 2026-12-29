/**
 * The API part of the Usage popup's Claude section (`ApiUsageLineWire`):
 * DevHub's tracked API spend this month against the hard limit
 * (`[claude] api_monthly_limit_usd`), or why the API is not used, with what to
 * do about a key that cannot be had. Only while `[claude] api_switch` is on.
 * Never a key: fixed words, the spend, the limit, and why a key could not be
 * read.
 */

import type { ApiCredit } from "../../model/tokenUsage.js";
import type { ApiUsageLineWire } from "../../ipc/usageLimits.js";
import { apiBar, type ApiFacts } from "./apiBar.js";
import { apiAllowance } from "./apiSpend.js";

/** What the ladder is climbed on, its allowance by what decides it. */
export interface ApiLineFacts extends Omit<ApiFacts, "allowance"> {
	readonly limitUsd: number;
	readonly credit: ApiCredit;
}

export function apiUsageLine(
	facts: ApiLineFacts,
): ApiUsageLineWire | undefined {
	const { credit, limitUsd } = facts;
	const bar = apiBar({
		...facts,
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
