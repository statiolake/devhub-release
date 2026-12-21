/**
 * The one resolver (`docs/secrets.md`): a secret reference to its value, in
 * main, at the moment of use — an Agent's start (each of its profile's
 * `secret_env`), the SDK backend's start (its API key), an extension's
 * `secrets.get`. Nothing else reads a value for use (`secrets migrate`
 * reads the old store's items only to move them, `migrate.ts`).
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
 * Every value it returns is a `SecretValue` and is added to main's redaction
 * set (`model/redactions.ts`) before it is returned.
 *
 * `[secrets] remember_until_quit` lists sources (`devhub://<namespace>`,
 * `op://<vault>`): a value of a source listed there is kept in main, as a
 * `SecretValue`, until DevHub quits (or the store is changed: `forget`);
 * any other is read again at each use. For `op://`, that is what brings
 * 1Password's prompts down to one per reference per run.
 */

import { Redactions } from "../../model/redactions.js";
import {
	MIGRATE_SECRETS,
	MIGRATED_NAMESPACE,
	SAVE_CLIPBOARD_AS_SECRET,
	sourceOf,
	type DevhubRef,
	type SecretRef,
} from "../../model/secretRef.js";
import type { SecretStore } from "./secretStore.js";
import { SecretValue } from "./secretValue.js";
import type { OpSource } from "./sources/op.js";

/** A reference that could not be resolved: the message is complete on its own. */
export class SecretRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SecretRefused";
	}
}

/**
 * Why a `devhub://local/<name>` has no value while the store before
 * references still holds `<name>`: it has not been moved yet.
 */
export function notMoved(ref: DevhubRef, label: string): string {
	return `${ref.uri} はまだ DevHub の保存先 (${label}) に移されていないため、使えませんでした。参照より前の項目 devhub.${ref.name} が残っています。マスターに、DevHub のコマンドラインの「${MIGRATE_SECRETS}」を実行してもらってください (ターミナルからなら \`devhub --tell secrets migrate\`。値は表示されず、何度実行しても同じです)。実行したあと、もう一度試してください。`;
}

/** Why a `devhub://` reference has no value, and how to put one in. */
export function notStored(ref: SecretRef, label: string): string {
	return `${ref.uri} は DevHub の保存先 (${label}) にないため、使えませんでした。マスターに、キーをコピーして DevHub のコマンドラインの「${SAVE_CLIPBOARD_AS_SECRET}」で ${ref.uri} に入れてもらってください (ターミナルからなら \`pbpaste | devhub --tell secrets set ${ref.uri}\`。値は標準入力から渡します)。入れたあと、もう一度試してください。`;
}

export interface SecretResolverOptions {
	readonly store: Pick<SecretStore, "get" | "has" | "label"> & {
		readonly legacy?: Pick<SecretStore["legacy"], "has">;
	};
	/** `[secrets] remember_until_quit`: the sources whose values are kept. */
	readonly rememberUntilQuit: () => readonly string[];
	/** Main's redaction set: every value resolved is added. */
	readonly redactions?: Redactions;
	/** 1Password (`sources/op.ts`), the person's `op` as `[runtimes] op` finds it. */
	readonly op: OpSource;
}

export class SecretResolver {
	readonly #options: SecretResolverOptions;
	readonly #kept = new Map<string, SecretValue>();
	/** `op://` references whose resolution failed in this run, and why. */
	readonly #failed = new Map<string, string>();
	readonly redactions: Redactions;
	/** 1Password, the one adapter over `op`: the login list reads it too (`credentials.ts`). */
	readonly op: OpSource;

	constructor(options: SecretResolverOptions) {
		this.#options = options;
		this.redactions = options.redactions ?? new Redactions();
		this.op = options.op;
	}

	/** The store's label, for messages. */
	get label(): string {
		return this.#options.store.label;
	}

	/**
	 * The value `ref` names, for the use `why` says (`プロファイル Codex の
	 * OPENAI_API_KEY`). Refused (`SecretRefused`) with a sentence that says
	 * why, starting with `why`, and what to do.
	 */
	async resolve(ref: SecretRef, why: string): Promise<SecretValue> {
		const kept = this.#kept.get(ref.uri);
		if (kept !== undefined) return kept;
		if (ref.scheme === "op") {
			let value: SecretValue;
			try {
				value = await this.op.read(ref);
			} catch (failure: unknown) {
				const message =
					failure instanceof Error ? failure.message : String(failure);
				this.#failed.set(ref.uri, message);
				throw new SecretRefused(`${why}: ${message}`);
			}
			this.#failed.delete(ref.uri);
			return this.#keep(ref, value);
		}
		let text: string | undefined;
		try {
			text = await this.#options.store.get(ref);
		} catch (failure: unknown) {
			throw new SecretRefused(
				`${why}: ${ref.uri} を DevHub の保存先 (${this.label}) から読めませんでした (${failure instanceof Error ? failure.message : String(failure)})。`,
			);
		}
		if (text === undefined || text.trim() === "")
			throw new SecretRefused(`${why}: ${await this.#absent(ref)}`);
		return this.#keep(ref, new SecretValue(text.trim()));
	}

	/** A value read: masked from now on, and kept when its source is listed. */
	#keep(ref: SecretRef, value: SecretValue): SecretValue {
		this.redactions.add(value.reveal("redaction"));
		if (this.#options.rememberUntilQuit().includes(sourceOf(ref)))
			this.#kept.set(ref.uri, value);
		return value;
	}

	/**
	 * Whether `ref` can be resolved now, asked without its value: the store's
	 * probe for `devhub://` (no prompt, no value). An `op://` reference is
	 * never probed (1Password would ask the person): it counts as readable
	 * until a resolution of it failed in this run.
	 */
	async readable(ref: SecretRef): Promise<boolean> {
		if (this.#kept.has(ref.uri)) return true;
		if (ref.scheme === "op") return !this.#failed.has(ref.uri);
		try {
			return await this.#options.store.has(ref);
		} catch {
			return false;
		}
	}

	/** Why `ref` cannot be resolved, in the words `resolve` would refuse with; none: it can. */
	async problem(ref: SecretRef): Promise<string | undefined> {
		if (await this.readable(ref)) return undefined;
		return ref.scheme === "op" ? this.#failed.get(ref.uri) : this.#absent(ref);
	}

	/**
	 * Why a `devhub://` reference has no value: not moved yet (the old item
	 * of its name is there, `notMoved`), or never stored (`notStored`).
	 */
	async #absent(ref: SecretRef): Promise<string> {
		const legacy = this.#options.store.legacy;
		if (
			ref.scheme === "devhub" &&
			ref.namespace === MIGRATED_NAMESPACE &&
			legacy !== undefined
		) {
			const moved = await legacy.has(ref.name).then(
				(there) => !there,
				() => true,
			);
			if (!moved) return notMoved(ref, this.label);
		}
		return notStored(ref, this.label);
	}

	/** The store changed, or the settings did: nothing kept is used again. */
	forget(): void {
		this.#kept.clear();
		this.#failed.clear();
	}
}
