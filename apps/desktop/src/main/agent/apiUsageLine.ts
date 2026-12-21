/**
 * The API part of the Usage popup's Claude section (`ApiUsageLineWire`):
 * DevHub's tracked API spend this month against the hard limit
 * (`[claude] api_monthly_limit_usd`), or why the API is not used, with how to
 * register a missing key. Only while `[claude] api_switch` is on. Built from
 * fixed words, the spend and the limit only: never a key.
 */

import type { ApiUsageLineWire, RegisterKeyWire } from "../../ipc/contract.js";
import type { ApiCreditWire } from "../../ipc/tokenUsage.js";
import { parseSecretRef } from "../../model/secretRef.js";

/** Where the key is stored when `[claude] api_keys` names none DevHub stores. */
export const DEFAULT_API_KEY = "devhub://local/anthropic-api-key";

/**
 * How to put the API key in DevHub's secret store, for this platform: under
 * `apiKey` (the first of `[claude] api_keys`) when it is one of DevHub's
 * references, else under `DEFAULT_API_KEY`.
 */
export function registerKey(
	apiKey: string | undefined,
	platform: NodeJS.Platform,
): RegisterKeyWire {
	const parsed = apiKey === undefined ? undefined : parseSecretRef(apiKey);
	const name =
		parsed !== undefined && !("problem" in parsed) && parsed.scheme === "devhub"
			? parsed.uri
			: DEFAULT_API_KEY;
	const mac = platform === "darwin";
	return {
		command: mac
			? `pbpaste | devhub --tell secrets set ${name}`
			: `devhub --tell secrets set ${name}`,
		// Plain stdin off macOS: no clipboard tool is bundled there.
		...(mac ? {} : { stdin: true }),
		console: "Console > Settings > API keys",
		consoleUrl: "https://platform.claude.com/settings/keys",
		...(apiKey === undefined
			? { setting: `api_keys = [${JSON.stringify(name)}]` }
			: {}),
	};
}

export interface ApiLineFacts {
	/** `[claude] api_switch`: off, there is no API part at all. */
	readonly apiSwitch: boolean;
	/** Whether the API key can be read (`KeyProbe`): undefined, none named. */
	readonly keyRegistered: boolean | undefined;
	/** The first of `[claude] api_keys`, as written: undefined, none listed. */
	readonly apiKey: string | undefined;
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
			register: registerKey(facts.apiKey, facts.platform),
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
