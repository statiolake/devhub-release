/**
 * Claude's API keys by their references, and what is known of each. No key
 * itself is ever here (`docs/claude-billing.md`, "Where the key is").
 */

import { withoutStop } from "../../model/cutText.js";
import { SETTINGS_HEADINGS } from "../../model/settingsSections.js";
import {
	KEY_MISSING,
	KEY_REGISTERED,
	type KeyRemedy,
	type KeyState,
} from "../../model/apiKey.js";
import { failureText } from "../../model/failure.js";
import { RETRY_LABEL } from "../../model/noticeWords.js";
import {
	type SecretRef,
	DEFAULT_API_KEY,
	secretRef,
} from "../../model/secretRef.js";

/** A reference of `[claude] api_keys`; none: the list is empty. */
export function apiKeySource(
	apiKeys: readonly string[],
	index = 0,
): SecretRef | undefined {
	const text = apiKeys[index];
	return text === undefined ? undefined : secretRef(text);
}

/** A source, in words for a message (never the key): the reference itself. */
export function describeSource(source: SecretRef): string {
	return source.uri;
}

/** How long a probe's answer is kept: a key stored now is seen within this. */
export const KEY_PROBE_TTL_MS = 30_000;

/**
 * Whether a key is there now, said without it (`SecretResolver.readable`: the
 * store's probe, no prompt and no value); refused, saying why, when the store
 * could not tell.
 */
export type KeyReadable = (source: SecretRef) => Promise<boolean>;

/**
 * What is known of a key that could not be read, for `why`: said with the
 * person's act that reads it once more (`AgentBilling.readKeyAgain`), wherever
 * it is shown.
 */
export function unreadKey(why: string): KeyState {
	return {
		kind: "unread",
		why: `${withoutStop(why.trim())}。「${RETRY_LABEL}」（DevHub の設定の「${SETTINGS_HEADINGS.apiKeys}」にもあります）を押すと、もう一度読みます。`,
	};
}

interface Probed {
	last?: { readonly state: KeyState; readonly at: number };
	asking?: Promise<KeyState> | undefined;
}

const sameState = (one: KeyState | undefined, other: KeyState): boolean =>
	one?.kind === "unread" && other.kind === "unread"
		? one.why === other.why
		: one?.kind === other.kind;

/**
 * What is known of each API key, looked at every round and at each launch. An
 * answer never holds main up: until it comes, `state` says the one before, and
 * one question of a source is asked at a time.
 */
export class KeyProbe {
	readonly #sources = new Map<string, Probed>();

	constructor(
		private readonly probe: KeyReadable,
		private readonly now: () => number = Date.now,
		/** What is known of a source changed (a key stored or removed, by any means). */
		private readonly changed?: () => void,
	) {}

	#of(source: SecretRef): Probed {
		let one = this.#sources.get(source.uri);
		if (one === undefined) {
			one = {};
			this.#sources.set(source.uri, one);
		}
		return one;
	}

	/** What is known of `source`; undefined: nothing yet, the first answer is still to come. */
	state(source: SecretRef): KeyState | undefined {
		void this.known(source);
		return this.#of(source).last?.state;
	}

	/** Whether `source` is known to be there. */
	readable(source: SecretRef): boolean {
		return this.state(source)?.kind === "registered";
	}

	/** What `source` is, waited for when nothing is known of it, or nothing lately enough. */
	known(source: SecretRef): Promise<KeyState> {
		const { asking, last } = this.#of(source);
		if (asking !== undefined) return asking;
		return last !== undefined && this.now() - last.at < KEY_PROBE_TTL_MS
			? Promise.resolve(last.state)
			: this.settled(source);
	}

	/** What `source` is now, asked anew and waited for: a key was just stored. */
	settled(source: SecretRef): Promise<KeyState> {
		const one = this.#of(source);
		const answered = (state: KeyState) => {
			// Asked again meanwhile, told (`learned`) or forgotten: what that
			// comes to is the answer to this one too.
			if (one.asking !== asking) return this.known(source);
			this.#know(one, state);
			return state;
		};
		const asking: Promise<KeyState> = this.probe(source).then(
			(there) => answered(there ? KEY_REGISTERED : KEY_MISSING),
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
	learned(source: SecretRef, state: KeyState): void {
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
 * could not be read says what to do itself.
 */
export function keyRemedy(
	source: SecretRef | undefined,
	state: KeyState | undefined,
): KeyRemedy | undefined {
	if (source === undefined) return { kind: "register", at: DEFAULT_API_KEY };
	if (state === undefined || state.kind === "registered") return undefined;
	return state.kind === "missing"
		? { kind: "register", at: source.uri }
		: { kind: "hint", words: state.why };
}
