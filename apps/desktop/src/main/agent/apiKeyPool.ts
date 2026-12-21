/**
 * Several API keys for the API backend, used one after another
 * (`[claude] api_keys`, `docs/multi-account.md`).
 *
 * Independent of the Claude accounts (`claudeAccounts.ts`): an API key's
 * credit belongs to its Console organization, not to a subscription, so a
 * key runs out on its own — the API refusing a request with "credit balance
 * is too low" — and the next key goes on, whatever account the Agent's
 * subscription is.
 *
 * Each key is a secret reference of `[claude] api_keys`
 * (`devhub://work/anthropic-api-key`), and the reference is what the log
 * lines and notices name it by. One key is a list of one: no pool, and a
 * refusal for credit is the API's being out (`ApiSpend.creditExhausted`).
 *
 * A refused key is out for `REFUSED_FOR_MS` (credit can be added in the
 * Console meanwhile), or until DevHub restarts. With every key out, the API
 * is out as before (`ApiSpend.creditExhausted`).
 */

import type { ClaudeConfig } from "../../model/config.js";
import { secretRef } from "../../model/secretRef.js";
import type { ApiKeySource } from "./apiKeySource.js";

/** How long a key refused for credit stays out before it is tried again. */
export const REFUSED_FOR_MS = 6 * 60 * 60 * 1000;

export interface ApiKeyPoolOptions {
	readonly claude: () => Pick<ClaudeConfig, "api_keys">;
	/** Whether a key can be read from the source now (`KeyProbe`); absent: it can. */
	readonly readable?: (source: ApiKeySource) => boolean;
	readonly now: () => number;
	readonly log: (line: string) => void;
}

export class ApiKeyPool {
	readonly #options: ApiKeyPoolOptions;
	/** References refused for credit, with when. */
	readonly #refused = new Map<string, number>();
	/** The reference each Agent's bridge was launched with. */
	readonly #launched = new Map<string, string>();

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
		if (this.#options.now() - at >= REFUSED_FOR_MS) {
			this.#refused.delete(label);
			return false;
		}
		return true;
	}

	#source(label: string): ApiKeySource {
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
	 * The key now: the pool's current key, or with no pool the one key.
	 * Undefined: none named, or none left.
	 */
	source(): ApiKeySource | undefined {
		if (!this.pooled) {
			const [only] = this.#options.claude().api_keys;
			return only === undefined ? undefined : this.#source(only);
		}
		const label = this.currentLabel();
		return label === undefined ? undefined : this.#source(label);
	}

	/** An Agent's bridge starts now: the key it is given, remembered for `refused`. */
	launch(agentId: string): ApiKeySource | undefined {
		const source = this.source();
		const label = this.currentLabel();
		if (this.pooled && label !== undefined) this.#launched.set(agentId, label);
		return source;
	}

	/** The reference an Agent's bridge runs with, when pooled. */
	labelOf(agentId: string): string | undefined {
		return this.#launched.get(agentId);
	}

	/**
	 * The API refused an Agent's request for want of credit. With a pool, its
	 * key is out and the answer is whether another key is left: `next` (the
	 * Agent should be restarted on it), else `none`. Without a pool: `none`.
	 */
	refused(agentId: string): "next" | "none" {
		if (!this.pooled) return "none";
		const label = this.#launched.get(agentId);
		if (label !== undefined && !this.#isOut(label)) {
			this.#refused.set(label, this.#options.now());
			this.#options.log(
				`[api-keys] ${label} refused for want of credit: out for ${String(REFUSED_FOR_MS / 3_600_000)} h`,
			);
		}
		const next = this.currentLabel();
		if (next === undefined) return "none";
		if (next !== label)
			this.#options.log(`[api-keys] ${agentId} goes on with the key ${next}`);
		return "next";
	}

	/** An Agent went away. */
	forget(agentId: string): void {
		this.#launched.delete(agentId);
	}
}
