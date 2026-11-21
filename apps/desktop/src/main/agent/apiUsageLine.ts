/**
 * The Usage widget's API line in the Claude section (`ApiUsageLineWire`):
 * this month's Console spend against the hard limit
 * (`[claude] api_monthly_limit_usd`), or why there is none, with how to
 * register the missing key. Built from fixed words, the spend and the limit
 * only: never a key, never a response body.
 */

import type { ApiUsageLineWire, RegisterKeyWire } from "../../ipc/contract.js";
import type { ApiCreditWire } from "../../ipc/tokenUsage.js";
import { spendProblem } from "./apiSpend.js";

export const DEFAULT_API_KEY_SECRET = "anthropic-api-key";
export const DEFAULT_ADMIN_KEY_SECRET = "anthropic-admin-key";

/** How to put a key in DevHub's secret store, for this platform. */
export function registerKey(
	key: "api" | "admin",
	secret: string | undefined,
	platform: NodeJS.Platform,
): RegisterKeyWire {
	const name =
		secret ??
		(key === "api" ? DEFAULT_API_KEY_SECRET : DEFAULT_ADMIN_KEY_SECRET);
	const mac = platform === "darwin";
	return {
		key,
		command: mac
			? `pbpaste | devhub --tell secrets set ${name}`
			: `devhub --tell secrets set ${name}`,
		// Plain stdin off macOS: no clipboard tool is bundled there.
		...(mac ? {} : { stdin: true }),
		console:
			key === "api"
				? "Console > Settings > API keys"
				: "Console > Settings > Admin keys",
		consoleUrl:
			key === "api"
				? "https://platform.claude.com/settings/keys"
				: "https://platform.claude.com/settings/admin-keys",
	};
}

export interface ApiLineFacts {
	/** Whether the API key can be read (`KeyProbe`): undefined, none named. */
	readonly keyRegistered: boolean | undefined;
	readonly apiKeySecret: string | undefined;
	readonly adminKeySecret: string | undefined;
	readonly limitUsd: number;
	readonly credit: ApiCreditWire;
	readonly platform: NodeJS.Platform;
}

export function apiUsageLine(facts: ApiLineFacts): ApiUsageLineWire {
	if (facts.keyRegistered !== true)
		return {
			kind: "unavailable",
			register: registerKey("api", facts.apiKeySecret, facts.platform),
		};
	if (!(facts.limitUsd > 0)) return { kind: "off" };
	const credit = facts.credit;
	if (credit.kind === "spend")
		return {
			kind: "spend",
			spendUsd: credit.spendUsd,
			limitUsd: facts.limitUsd,
			...(credit.spendUsd >= facts.limitUsd ? { reached: true } : {}),
		};
	const reason = spendProblem(credit.why);
	return {
		kind: "unknown",
		reason,
		...(reason === "Register Admin Key"
			? {
					register: registerKey("admin", facts.adminKeySecret, facts.platform),
				}
			: {}),
	};
}
