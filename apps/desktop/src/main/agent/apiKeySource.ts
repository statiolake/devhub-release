/**
 * Claude's API key, by its reference (`docs/claude-billing.md`): one of
 * `[claude] api_keys`, a secret reference (`model/secretRef.ts`). Main
 * resolves it at the SDK backend's start and hands it over in a file the
 * bridge reads and deletes (`sdkBridgeMain.ts`); nothing here holds it.
 */

import { secretRef, type SecretRef } from "../../model/secretRef.js";

/** The API key in use, as its reference. */
export type ApiKeySource = SecretRef;

/** A reference of `[claude] api_keys`; none: the list is empty. */
export function apiKeySource(
	apiKeys: readonly string[],
	index = 0,
): ApiKeySource | undefined {
	const text = apiKeys[index];
	return text === undefined ? undefined : secretRef(text);
}

/** A source, in words for a message (never the key): the reference itself. */
export function describeSource(source: ApiKeySource): string {
	return source.uri;
}

/** How long a probe's answer is kept: a key stored now is seen within this. */
export const KEY_PROBE_TTL_MS = 30_000;

/**
 * Whether a key can be read now, said without it (`SecretResolver.readable`:
 * the store's probe, no prompt and no value): the SDK backend is chosen only
 * where one can (`claudeBilling.ts`). It may answer later (a Keychain call
 * can take a second).
 */
export type KeyReadable = (source: ApiKeySource) => boolean | Promise<boolean>;

/**
 * `KeyReadable`, kept for `KEY_PROBE_TTL_MS` per source: asked every round
 * and at each launch, so the store is asked at most twice a minute.
 *
 * An answer that comes later never holds main up: until it comes,
 * `readable` says the previous answer (no, before the first), one question
 * at a time, and `changed` is called when it differs.
 */
export class KeyProbe {
	#last:
		| { readonly key: string; readonly at: number; readonly readable: boolean }
		| undefined;

	/** The last answer, kept across `invalidate`, so a change can be told. */
	#said: { readonly key: string; readonly readable: boolean } | undefined;

	constructor(
		private readonly probe: KeyReadable,
		private readonly now: () => number = Date.now,
		/** The answer for a source changed (a key stored or removed, by any means). */
		private readonly changed?: () => void,
	) {}

	readable(source: ApiKeySource): boolean {
		const key = source.uri;
		const now = this.now();
		const last = this.#last;
		if (
			last !== undefined &&
			last.key === key &&
			now - last.at < KEY_PROBE_TTL_MS
		)
			return last.readable;
		const before =
			this.#said !== undefined && this.#said.key === key
				? this.#said.readable
				: false;
		if (this.#asking === key) return before;
		let answer: boolean | Promise<boolean>;
		try {
			answer = this.probe(source);
		} catch {
			answer = false;
		}
		if (typeof answer === "boolean") return this.#answered(key, now, answer);
		this.#asking = key;
		const generation = ++this.#generation;
		void answer
			.catch(() => false)
			.then((readable) => {
				if (this.#asking === key) this.#asking = undefined;
				// Forgotten meanwhile (`invalidate`): the next question is the one that counts.
				if (generation !== this.#generation) return;
				this.#last = { key, at: this.now(), readable };
				this.#said = { key, readable };
				if (readable !== before) this.changed?.();
			});
		return before;
	}

	/** The question being asked now, for which source. */
	#asking: string | undefined;
	#generation = 0;

	#answered(key: string, at: number, readable: boolean): boolean {
		this.#last = { key, at, readable };
		const said = this.#said;
		this.#said = { key, readable };
		if (said !== undefined && said.key === key && said.readable !== readable)
			this.changed?.();
		return readable;
	}

	/** Forget the answer: the bridge just failed to read the key, or one was stored. */
	invalidate(): void {
		this.#last = undefined;
		this.#asking = undefined;
		this.#generation += 1;
	}
}

/**
 * How to add the missing key, as a command to run (never the key). A
 * 1Password reference is missing only once reading it failed in this run
 * (`SecretResolver.readable`): what to check. 1Password's own reason is in
 * DevHub's log line of that start (`[claude-billing] … starts on the CLI`).
 */
export function addKeyHint(
	source: ApiKeySource | undefined,
): string | undefined {
	if (source === undefined) return undefined;
	if (source.scheme === "devhub")
		return `pbpaste | devhub --tell secrets set ${source.uri}`;
	return `${source.uri} を 1Password から読めませんでした。1Password アプリを開いてロックを解除し、設定 > 開発者 の「1Password CLI と連携」がオンで、その項目とフィールドがあるか確かめてください (op が見つからないなら [runtimes] op にそのパスを書く)`;
}
