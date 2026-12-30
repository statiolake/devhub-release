/**
 * Several API keys for the API backend, used one after another (`[claude]
 * api_keys`; `docs/multi-account.md`, "API keys").
 */

import { type AgentId } from "../../model/ids.js";
import type { ClaudeConfig } from "../../model/configTables/claude.js";
import { type SecretRef, secretRef } from "../../model/secretRef.js";
import { CREDIT_RECHECK_MS } from "../../model/tokenPrices.js";
import { timeLength } from "../../model/amounts.js";
import type { KeyProbe } from "./apiKeySource.js";

export interface ApiKeyPoolOptions {
	readonly claude: () => Pick<ClaudeConfig, "api_keys">;
	/** Absent: it can. */
	readonly readable?: KeyProbe["readable"];
	readonly now: () => number;
	readonly log: (line: string) => void;
}

/** Whether another key of the pool is left once one is out of credit. */
export type KeyLeft = "next" | "none";

export class ApiKeyPool {
	readonly #options: ApiKeyPoolOptions;
	/**
	 * References refused for credit, with when; in memory only, so a restart of
	 * DevHub tries them again.
	 */
	readonly #refused = new Map<string, number>();

	constructor(options: ApiKeyPoolOptions) {
		this.#options = options;
	}

	/** Whether `[claude] api_keys` names a pool: more than one key. */
	get pooled(): boolean {
		return this.#options.claude().api_keys.length > 1;
	}

	#isOut(label: string): boolean {
		const at = this.#refused.get(label);
		if (at === undefined) return false;
		if (this.#options.now() - at >= CREDIT_RECHECK_MS) {
			this.#refused.delete(label);
			return false;
		}
		return true;
	}

	#source(label: string): SecretRef {
		return secretRef(label);
	}

	/** The reference in use now: the first neither refused nor unreadable. */
	currentLabel(): string | undefined {
		const readable = this.#options.readable ?? (() => true);
		return this.#options
			.claude()
			.api_keys.find(
				(label) => !this.#isOut(label) && readable(this.#source(label)),
			);
	}

	/**
	 * The key now: the pool's current key, or with none that can be read the
	 * first that has credit, whose state says why; with no pool the one key.
	 * Undefined: none named, or none left.
	 */
	source(): SecretRef | undefined {
		const keys = this.#options.claude().api_keys;
		const label = this.pooled
			? (this.currentLabel() ?? keys.find((one) => !this.#isOut(one)))
			: keys[0];
		return label === undefined ? undefined : this.#source(label);
	}

	/**
	 * The API refused a request of an Agent's for want of credit, made on the key
	 * `label` names (undefined: not known which). With one key there is no pool to
	 * put it out of, and the API itself is out (`ApiSpend.creditExhausted`).
	 */
	refused(agentId: AgentId, label: string | undefined): KeyLeft {
		if (!this.pooled) return "none";
		if (label !== undefined && !this.#isOut(label)) {
			this.#refused.set(label, this.#options.now());
			this.#options.log(
				`[api-keys] ${label} refused for want of credit: out for ${timeLength(CREDIT_RECHECK_MS, { language: "en" })}`,
			);
		}
		const next = this.currentLabel();
		if (next === undefined) return "none";
		if (next !== label)
			this.#options.log(`[api-keys] ${agentId} goes on with the key ${next}`);
		return "next";
	}
}
