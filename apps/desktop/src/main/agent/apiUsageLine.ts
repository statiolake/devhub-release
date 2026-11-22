/**
 * The API part of the Usage popup's Claude section (`ApiUsageLineWire`):
 * DevHub's tracked API spend this month against the hard limit
 * (`[claude] api_monthly_limit_usd`), or why the API is not used, with how to
 * register a missing key. Only while `[claude] api_switch` is on. Built from
 * fixed words, the spend and the limit only: never a key.
 */

import type { ApiUsageLineWire, RegisterKeyWire } from "../../ipc/contract.js";
import type { ApiCreditWire } from "../../ipc/tokenUsage.js";

export const DEFAULT_API_KEY_SECRET = "anthropic-api-key";

/** How to put the API key in DevHub's secret store, for this platform. */
export function registerKey(
	secret: string | undefined,
	platform: NodeJS.Platform,
): RegisterKeyWire {
	const name = secret ?? DEFAULT_API_KEY_SECRET;
	const mac = platform === "darwin";
	return {
		command: mac
			? `pbpaste | devhub --tell secrets set ${name}`
			: `devhub --tell secrets set ${name}`,
		// Plain stdin off macOS: no clipboard tool is bundled there.
		...(mac ? {} : { stdin: true }),
		console: "Console > Settings > API keys",
		consoleUrl: "https://platform.claude.com/settings/keys",
	};
}

export interface ApiLineFacts {
	/** `[claude] api_switch`: off, there is no API part at all. */
	readonly apiSwitch: boolean;
	/** Whether the API key can be read (`KeyProbe`): undefined, none named. */
	readonly keyRegistered: boolean | undefined;
	readonly apiKeySecret: string | undefined;
	readonly limitUsd: number;
	readonly credit: ApiCreditWire;
	readonly platform: NodeJS.Platform;
}

export function apiUsageLine(
	facts: ApiLineFacts,
): ApiUsageLineWire | undefined {
	if (!facts.apiSwitch) return undefined;
	if (facts.keyRegistered !== true)
		return {
			kind: "no-api-key",
			register: registerKey(facts.apiKeySecret, facts.platform),
		};
	if (!(facts.limitUsd > 0)) return { kind: "limit-zero" };
	if (facts.credit.exhausted !== undefined)
		return { kind: "credit-exhausted", at: facts.credit.exhausted.at };
	return {
		kind: "spend",
		spendUsd: facts.credit.spendUsd,
		limitUsd: facts.limitUsd,
	};
}
