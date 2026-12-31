/**
 * Why Claude's API cannot be used now, as one ladder whose first rung that
 * stands is the reason (`docs/claude-billing.md`, "Why the API is not used").
 */

import type { SecretRef } from "../../model/secretRef.js";
import { CLAUDE } from "../../model/configTables/claude.js";
import { NO_KEY_REGISTERED } from "../../model/apiKey.js";
import type { KeyState, KeyRemedy } from "../../model/apiKey.js";
import type { Reason } from "../../model/refusal.js";
import { keyRemedy } from "./apiKeySource.js";
import type { ApiAllowance } from "./apiSpend.js";

export type ApiBar = {
	/** A part of a sentence: for the log, and for the person. */
	readonly why: Reason;
} & (
	| {
			readonly kind: /** `[claude] api_switch` is off. */
			| "off"
				/** Not known yet whether there is a key: the next look says. */
				| "key-unknown";
	  }
	| {
			readonly kind: /** No key is named, or none of them is left. */
			| "no-key"
				/** The one named is registered nowhere. */
				| "key-missing"
				/** It could not be told, or read. */
				| "key-unread";
			readonly remedy: KeyRemedy;
	  }
	| {
			/** The hard monthly limit, or the credit (`apiAllowance`). */
			readonly kind: "limit";
			readonly limit: Exclude<ApiAllowance, { readonly allowed: true }>["why"];
	  }
);

/** What the ladder is climbed on. */
export interface ApiFacts {
	/** `[claude] api_switch`. */
	readonly enabled: boolean;
	/** The key that would be used; undefined: none named, or none left. */
	readonly source: SecretRef | undefined;
	/** What is known of it (`KeyProbe.state`); undefined: nothing yet. */
	readonly key: KeyState | undefined;
	readonly allowance: ApiAllowance;
}

/** What stands first between Claude and its API now; undefined: it may be used. */
export function apiBar(facts: ApiFacts): ApiBar | undefined {
	return rungs(facts)[0];
}

/** What takes an Agent that runs on the API off it now; undefined: it goes on. */
export function apiLeave(facts: ApiFacts): ApiBar | undefined {
	return rungs(facts).find(takesOff);
}

/** Every rung that stands, the first first. */
function rungs({ enabled, source, key, allowance }: ApiFacts): ApiBar[] {
	const off: ApiBar | undefined = enabled
		? undefined
		: {
				kind: "off",
				why: {
					message: "the API backend is turned off",
					shown: `設定の「${CLAUDE.keys.api_switch.row.label}」がオフです`,
				},
			};
	const limit: ApiBar | undefined = allowance.allowed
		? undefined
		: { kind: "limit", limit: allowance.why, why: allowance.blocked };
	return [off, keyBar(source, key), limit].filter((one) => one !== undefined);
}

/** What stands between Claude and a key; undefined: there is one. */
function keyBar(
	source: SecretRef | undefined,
	key: KeyState | undefined,
): ApiBar | undefined {
	if (key?.kind !== "registered" || source === undefined) {
		const remedy = keyRemedy(source, key);
		if (remedy === undefined)
			return {
				kind: "key-unknown",
				why: {
					message: "whether there is an API key is not known yet",
					shown: "API キーがあるかをまだ確かめています",
				},
			};
		if (source === undefined)
			return {
				kind: "no-key",
				remedy,
				why: {
					message: "no API key is named, or none is left",
					shown: "使える API キーがありません",
				},
			};
		return remedy.kind === "register"
			? {
					kind: "key-missing",
					remedy,
					why: {
						message: `no API key is registered at ${source.uri}`,
						shown: NO_KEY_REGISTERED,
					},
				}
			: {
					kind: "key-unread",
					remedy,
					why: {
						message: `the API key at ${source.uri} cannot be read: ${remedy.words}`,
						shown: "API キーを読めません",
					},
				};
	}
	return undefined;
}

function takesOff(bar: ApiBar): boolean {
	switch (bar.kind) {
		case "off":
		case "no-key":
		case "key-missing":
			return true;
		case "key-unknown":
		case "key-unread":
			return false;
		case "limit":
			return bar.limit !== "unread";
	}
}
