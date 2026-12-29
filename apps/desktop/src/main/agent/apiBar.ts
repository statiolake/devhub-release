/**
 * Why Claude's API cannot be used now: the one ladder everything about it goes
 * by, whichever rung stands first (`docs/claude-billing.md`). Whether an Agent
 * may start on the API, whether one on it has to leave, what the person is
 * told, and what the Usage popup says are read off the same rung.
 *
 * Two questions are asked of it, and they differ on purpose. Any rung keeps an
 * Agent from starting on the API. One that runs on it has the key already, and
 * is taken off only by a rung that ends its use (`apiLeave`), whatever rung
 * stands before it: not by a key that cannot be read again just now, nor by
 * a spend that is whole in moments.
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
			/** What the person does about it. */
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
	if (key !== "registered" || source === undefined) {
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
		return remedy.hint === undefined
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
						message: `the API key at ${source.uri} cannot be read: ${remedy.hint}`,
						shown: "API キーを読めません",
					},
				};
	}
	return undefined;
}

/** Whether `bar` takes an Agent that runs on the API off it. */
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
