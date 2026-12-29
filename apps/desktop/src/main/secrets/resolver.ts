/**
 * The one resolver (`docs/secrets.md`): a secret reference to its value, in
 * main, at the moment of use — an Agent's start (each of its profile's
 * `secret_env`), a Claude CLI's start on the API key, an extension's
 * `secrets.get`. Nothing else reads a value for use (`secrets migrate`
 * reads the old store's items only to move them, `migrate.ts`; an import of
 * logins reads the ones it would replace only to compare them,
 * `loginImport.ts`).
 *
 * Each scheme is a source behind it:
 *
 * - `devhub://` is DevHub's own store (`secretStore.ts`). Resolving it asks
 *   the person nothing.
 * - `op://` is 1Password, read through the person's `op` CLI
 *   (`sources/op.ts`), which may make 1Password ask the person (Touch ID).
 *   It cannot be asked whether a reference is readable without reading it,
 *   so an `op://` reference counts as readable until a resolution of it
 *   fails in this run (`readable`); the failure is its `problem` until it
 *   is read, or until `forget`.
 *
 * Every value it returns is a `SecretValue`, masked from when it is made.
 *
 * `[secrets] remember_until_quit` lists sources (`devhub://<namespace>`,
 * `op://<vault>`): a value of a source listed there is kept in main, as a
 * `SecretValue`, until DevHub quits (or the store is changed: `forget`);
 * any other is read again at each use. For `op://`, that is what brings
 * 1Password's prompts down to one per reference per run.
 */

import { hasWords } from "../../model/hasWords.js";
import { failureText } from "../../model/failure.js";
import {
	SECRETS_PAGE,
	sourceOf,
	type SecretRef,
} from "../../model/secretRef.js";
import type { SecretStore, StoreLabel } from "./secretStore.js";
import { SecretValue } from "./secretValue.js";
import type { OpSource } from "./sources/op.js";
import { type Reason, reasonIn, Refusal } from "../../model/refusal.js";
import { unreadReason } from "../failureReason.js";

/** A reference that could not be resolved: the message is complete on its own. */
export class SecretRefused extends Refusal {
	constructor(message: string, shown?: string, options?: ErrorOptions) {
		super(message, shown, options);
		this.name = "SecretRefused";
	}
}

/**
 * No value is registered at a `devhub://` reference: the one refusal the
 * person can end by typing the value on the Settings page (`secretDesk.ts`).
 * Its message is for whoever asked, an Agent included.
 */
export class SecretMissing extends SecretRefused {
	readonly ref: string;

	constructor(ref: string, message: string, shown?: string) {
		super(message, shown);
		this.name = "SecretMissing";
		this.ref = ref;
	}
}

/**
 * Why a `devhub://` reference has no value, and whom to ask for one: what
 * every program and Agent that needed it reads, and the person. The person is
 * told by a notice too, with the button that opens the page (`SecretDesk.missing`).
 */
export function notStored(ref: SecretRef, label: StoreLabel): Reason {
	const why = `${ref.uri} の値が DevHub の保存先 (${label}) に登録されていないため、使えませんでした。`;
	return {
		message: `${why}登録は、マスターが${SECRETS_PAGE}で行います (値はその画面で入力します)。エージェントは、そこで ${ref.uri} を登録してもらうようマスターに頼んでください: 値を聞いたり受け取ったりする必要はありません。登録したあと、もう一度試してください。`,
		shown: `${why}${SECRETS_PAGE}で登録してから、もう一度試してください。`,
	};
}

export interface SecretResolverOptions {
	readonly store: Pick<SecretStore, "get" | "has" | "label" | "whyAbsent">;
	/** `[secrets] remember_until_quit`: the sources whose values are kept. */
	readonly rememberUntilQuit: () => readonly string[];
	/** 1Password (`sources/op.ts`), the person's `op` as `[runtimes] op` finds it. */
	readonly op: OpSource;
	/** A value was handed out for use, now: when each was last used (`secretUsed.ts`). */
	readonly used?: (ref: SecretRef) => void;
	/** A value was needed and none is registered: the person is told (`secretDesk.ts`). */
	readonly missing?: (ref: string) => void;
}

export class SecretResolver {
	readonly #options: SecretResolverOptions;
	/**
	 * `forget` puts another in its place: a value whose read was under way then
	 * is kept in the one that is gone.
	 */
	#kept = new Map<string, SecretValue>();
	/** `op://` references whose resolution failed in this run, and with what. */
	#failed = new Map<string, unknown>();
	/** 1Password, the one adapter over `op`: the login list reads it too (`credentials.ts`). */
	readonly op: OpSource;

	constructor(options: SecretResolverOptions) {
		this.#options = options;
		this.op = options.op;
	}

	/**
	 * Whether what is of `source` is kept until DevHub quits: its values here;
	 * the approvals of their use and a vault's list in `Credentials`.
	 */
	keeps(source: string): boolean {
		return this.#options.rememberUntilQuit().includes(source);
	}

	/** The store's label, for messages. */
	get label(): StoreLabel {
		return this.#options.store.label;
	}

	/**
	 * The value `ref` names, for the use `why` says (`プロファイル Codex の
	 * OPENAI_API_KEY`). Refused (`SecretRefused`) with a sentence that says
	 * why, starting with `why`, and what to do.
	 */
	async resolve(ref: SecretRef, why: string): Promise<SecretValue> {
		const held = this.#kept;
		const failed = this.#failed;
		const kept = held.get(ref.uri);
		if (kept !== undefined) {
			this.#options.used?.(ref);
			return kept;
		}
		if (ref.scheme === "op") {
			let value: SecretValue;
			try {
				value = await this.op.read(ref);
			} catch (failure: unknown) {
				const message = failureText(failure);
				failed.set(ref.uri, failure);
				throw new SecretRefused(
					`${why}: ${message}`,
					`${why}: ${unreadReason(failure, ref.uri)}`,
					{ cause: failure },
				);
			}
			failed.delete(ref.uri);
			return this.#keep(ref, value, held);
		}
		let text: string | undefined;
		try {
			text = await this.#options.store.get(ref);
		} catch (failure: unknown) {
			throw this.#unread(ref, why, failure);
		}
		if (!hasWords(text)) {
			let known: Reason | undefined;
			try {
				known = await this.#options.store.whyAbsent(ref);
			} catch (failure: unknown) {
				throw this.#unread(ref, why, failure);
			}
			const { message, shown } = reasonIn(
				known ?? notStored(ref, this.label),
				(said) => `${why}: ${said}`,
			);
			if (known !== undefined) throw new SecretRefused(message, shown);
			this.#options.missing?.(ref.uri);
			throw new SecretMissing(ref.uri, message, shown);
		}
		return this.#keep(ref, new SecretValue(text.trim()), held);
	}

	/** A value read for use: kept when its source is listed. */
	#keep(
		ref: SecretRef,
		value: SecretValue,
		held: Map<string, SecretValue>,
	): SecretValue {
		this.#options.used?.(ref);
		if (this.keeps(sourceOf(ref))) held.set(ref.uri, value);
		return value;
	}

	/**
	 * Whether `ref` can be resolved now, asked without its value: the store's
	 * probe for `devhub://` (no prompt). Refused, saying why, for one that is,
	 * or may be, there and cannot be read: "no" is only ever that none is there.
	 * An `op://` reference is never probed (1Password would ask the person): it
	 * counts as readable until a resolution of it failed in this run, and is
	 * refused as that was from then on.
	 */
	async readable(ref: SecretRef): Promise<boolean> {
		if (this.#kept.has(ref.uri)) return true;
		if (ref.scheme === "op") {
			if (this.#failed.has(ref.uri)) throw this.#failed.get(ref.uri);
			return true;
		}
		return this.#options.store.has(ref);
	}

	/**
	 * What the store could not say of `ref`, refused with its reason (`cause`)
	 * and whom to ask: never `SecretMissing`, which has the person register a
	 * value that may be there.
	 */
	#unread(ref: SecretRef, why: string, failure: unknown): SecretRefused {
		return new SecretRefused(
			`${why}: ${ref.uri} を DevHub の保存先 (${this.label}) から読めませんでした (${failureText(failure)})。直すのはマスターです。エージェントは、この理由をそのまま伝えて頼んでください。`,
			`${why}: ${ref.uri} を DevHub の保存先 (${this.label}) から読めませんでした: ${unreadReason(failure, ref.uri)}`,
			{ cause: failure },
		);
	}

	/** The store changed, or the settings did: nothing kept is used again. */
	forget(): void {
		this.#kept = new Map();
		this.#failed = new Map();
	}
}
