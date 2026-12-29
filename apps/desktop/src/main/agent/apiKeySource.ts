/**
 * Claude's API key, by its reference (`docs/claude-billing.md`): one of
 * `[claude] api_keys`, a secret reference (`model/secretRef.ts`). Main
 * resolves it at each start of a CLI on it and hands it over in a file the
 * start reads and deletes (`apiKeyStart.ts`); nothing here holds it.
 */

import { withoutStop } from "../../model/cutText.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import type { KeyState, KeyRemedy } from "../../model/apiKey.js";
import { failureText } from "../../model/failure.js";
import { RETRY_LABEL } from "../../model/noticeWords.js";
import {
	DEFAULT_API_KEY,
	secretRef,
	type SecretRef,
} from "../../model/secretRef.js";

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
 * Whether a key is there now, said without it (`SecretResolver.readable`: the
 * store's probe, no prompt and no value); refused, saying why, when the store
 * could not tell.
 */
export type KeyReadable = (source: ApiKeySource) => Promise<boolean>;

/**
 * What is known of a key that could not be read, for `why`: said with the
 * person's act that reads it once more (`AgentBilling.readKeyAgain`), wherever
 * it is shown. DevHub does not do it by itself where that asks the person
 * (1Password).
 */
export function unreadKey(why: string): KeyState {
	return {
		unread: `${withoutStop(why.trim())}。「${RETRY_LABEL}」（DevHub の設定の「${SETTINGS_HEADINGS.apiKeys}」にもあります）を押すと、もう一度読みます。`,
	};
}

/** What is known of one source. */
interface Probed {
	/** The last answer, and when it came: what is said until the next one. */
	last?: { readonly state: KeyState; readonly at: number };
	/** The question being asked now. */
	asking?: Promise<KeyState> | undefined;
}

const sameState = (one: KeyState | undefined, other: KeyState): boolean =>
	typeof one === "object" && typeof other === "object"
		? one.unread === other.unread
		: one === other;

/**
 * What is known of each API key (`KeyReadable`), kept for `KEY_PROBE_TTL_MS`:
 * asked every round and at each launch, so the store is asked at most twice a
 * minute of each.
 *
 * An answer never holds main up: until it comes, `state` says the one before,
 * one question of a source at a time, and `changed` is called when it differs.
 * One that could not be had is kept as that, with why, and never as "missing".
 */
export class KeyProbe {
	readonly #sources = new Map<string, Probed>();

	constructor(
		private readonly probe: KeyReadable,
		private readonly now: () => number = Date.now,
		/** What is known of a source changed (a key stored or removed, by any means). */
		private readonly changed?: () => void,
	) {}

	#of(source: ApiKeySource): Probed {
		let one = this.#sources.get(source.uri);
		if (one === undefined) {
			one = {};
			this.#sources.set(source.uri, one);
		}
		return one;
	}

	/** What is known of `source`; undefined: nothing yet, the first answer is still to come. */
	state(source: ApiKeySource): KeyState | undefined {
		void this.known(source);
		return this.#of(source).last?.state;
	}

	/** Whether `source` is known to be there: the key is given only then (`claudeBilling.ts`). */
	readable(source: ApiKeySource): boolean {
		return this.state(source) === "registered";
	}

	/** What `source` is, waited for when nothing is known of it, or nothing lately enough. */
	known(source: ApiKeySource): Promise<KeyState> {
		const { asking, last } = this.#of(source);
		if (asking !== undefined) return asking;
		return last !== undefined && this.now() - last.at < KEY_PROBE_TTL_MS
			? Promise.resolve(last.state)
			: this.settled(source);
	}

	/** What `source` is now, asked anew and waited for: a key was just stored. */
	settled(source: ApiKeySource): Promise<KeyState> {
		const one = this.#of(source);
		const answered = (state: KeyState) => {
			// Asked again meanwhile, told (`learned`) or forgotten: what that
			// comes to is the answer to this one too.
			if (one.asking !== asking) return this.known(source);
			this.#know(one, state);
			return state;
		};
		const asking: Promise<KeyState> = this.probe(source).then(
			(there) => answered(there ? "registered" : "missing"),
			(failure: unknown) => answered(unreadKey(failureText(failure))),
		);
		one.asking = asking;
		return asking;
	}

	#know(one: Probed, state: KeyState): void {
		const before = one.last?.state;
		one.last = { state, at: this.now() };
		one.asking = undefined;
		if (!sameState(before, state)) this.changed?.();
	}

	/**
	 * What reading `source` for use came to, which is more than the probe can
	 * tell: a locked Keychain says that the item is there, and refuses its value.
	 */
	learned(source: ApiKeySource, state: KeyState): void {
		this.#know(this.#of(source), state);
	}

	/** The store changed: every source is asked again. */
	invalidate(): void {
		for (const one of this.#sources.values()) {
			if (one.last !== undefined)
				one.last = { ...one.last, at: Number.NEGATIVE_INFINITY };
			one.asking = undefined;
		}
	}
}

/** Where a Claude API key is made: the Console's own page. */
export const CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";

/**
 * What the person does about `source`, a key that is `state` (`KeyProbe`), or
 * about no key named at all, which registers one under DevHub's own name for
 * it; undefined: nothing, since it is there, or it is not known yet. One that
 * could not be read says what to do itself, 1Password's too: only DevHub's own
 * store says that none is there (`SecretResolver.readable`).
 */
export function keyRemedy(
	source: ApiKeySource | undefined,
	state: KeyState | undefined,
): KeyRemedy | undefined {
	if (source === undefined) return { register: DEFAULT_API_KEY };
	if (state === undefined || state === "registered") return undefined;
	return state === "missing"
		? { register: source.uri }
		: { hint: state.unread };
}
