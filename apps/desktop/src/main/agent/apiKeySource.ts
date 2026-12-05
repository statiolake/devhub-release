/**
 * Where Claude's API key is, said without it (`docs/claude-billing.md`).
 *
 * The settings name it: an item of DevHub's secret store
 * (`main/secrets/secretStore.ts`: the Keychain on macOS, a file elsewhere,
 * by `secretFileRefusal`'s rule), or an environment variable. The SDK backend reads it from
 * there itself, into the SDK's `env` option only (`sdkBridgeMain.ts`).
 */

import type { ClaudeConfig } from "../../model/config.js";
import {
	secretFileRefusal,
	type SecretFileStat,
} from "../secrets/secretFile.js";
import type { SecretLocation, SecretStore } from "../secrets/secretStore.js";

export type ApiKeySource =
	| SecretLocation
	| { readonly kind: "env"; readonly name: string };

/** The source `[claude]` names, the secret store first; none: nowhere is named. */
export function apiKeySource(
	claude: Pick<ClaudeConfig, "api_key_secret" | "api_key_env">,
	store: Pick<SecretStore, "locate">,
): ApiKeySource | undefined {
	if (claude.api_key_secret !== undefined)
		return store.locate(claude.api_key_secret);
	if (claude.api_key_env !== undefined)
		return { kind: "env", name: claude.api_key_env };
	return undefined;
}

/** A source, in words for a message (never the key). */
export function describeSource(source: ApiKeySource): string {
	switch (source.kind) {
		case "keychain":
			return `the Keychain item ${source.service}`;
		case "file":
			return `the file ${source.path}`;
		case "env":
			return `$${source.name}`;
	}
}

/**
 * Whether a key can be read from `source` now, said without it: the SDK
 * backend is chosen only where one can (`claudeBilling.ts`). Cheap, and never
 * holding the key:
 *
 * - the Keychain: `security find-generic-password -s <service>` without `-w`
 *   reads only the item's attributes, so it neither prompts nor prints the
 *   key; any failure (no item, a locked or denied Keychain) is "no";
 * - the file: there, by the rule the bridge reads it by
 *   (`secretFileRefusal`: a file of this login's own, not a symlink, 0600),
 *   and not empty;
 * - the variable: set, and not blank.
 */
export interface KeyProbePorts {
	/**
	 * `security`'s exit: 0, the item is there. Its output is never read. On
	 * the Mac it is a child process waited for without blocking main (a
	 * Keychain call can take a second): the answer comes later.
	 */
	readonly keychainHas: (service: string) => boolean | Promise<boolean>;
	/** The file's `lstat`; none: it is not there. */
	readonly fileStat: (
		path: string,
	) => (SecretFileStat & { readonly size: number }) | undefined;
	readonly environment: Readonly<Record<string, string | undefined>>;
}

export function keyReadable(
	source: ApiKeySource,
	ports: KeyProbePorts,
): boolean | Promise<boolean> {
	try {
		switch (source.kind) {
			case "keychain": {
				const has = ports.keychainHas(source.service);
				return typeof has === "boolean" ? has : has.catch(() => false);
			}
			case "file": {
				const stat = ports.fileStat(source.path);
				return (
					stat !== undefined &&
					secretFileRefusal(source.path, stat) === undefined &&
					stat.size > 0
				);
			}
			case "env":
				return (ports.environment[source.name] ?? "").trim() !== "";
		}
	} catch {
		return false;
	}
}

/** How long a probe's answer is kept: a key stored now is seen within this. */
export const KEY_PROBE_TTL_MS = 30_000;

/**
 * `keyReadable`, kept for `KEY_PROBE_TTL_MS` per source: asked every round
 * and at each launch, so the Keychain is asked at most twice a minute.
 *
 * An answer that comes later (the Keychain, `localKeyProbePorts`) never holds
 * main up: until it comes, `readable` says the previous answer (no, before
 * the first), one question at a time, and `changed` is called when it differs.
 */
export class KeyProbe {
	#last:
		| { readonly key: string; readonly at: number; readonly readable: boolean }
		| undefined;

	/** The last answer, kept across `invalidate`, so a change can be told. */
	#said: { readonly key: string; readonly readable: boolean } | undefined;

	constructor(
		private readonly ports: KeyProbePorts,
		private readonly now: () => number = Date.now,
		/** The answer for a source changed (a key stored or removed, by any means). */
		private readonly changed?: () => void,
	) {}

	readable(source: ApiKeySource): boolean {
		const key = `${source.kind}:${describeSource(source)}`;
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
		const answer = keyReadable(source, this.ports);
		if (typeof answer === "boolean") return this.#answered(key, now, answer);
		this.#asking = key;
		const generation = ++this.#generation;
		void answer.then((readable) => {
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

/** The probe's ports on this Mac: `security` run as a child, never waited for on main's thread. */
export function localKeyProbePorts(
	execFile: (
		file: string,
		args: readonly string[],
		options: { readonly timeout: number },
		callback: (error: Error | null) => void,
	) => unknown,
	lstatSync: (path: string) => SecretFileStat & { readonly size: number },
	environment: Readonly<Record<string, string | undefined>> = process.env,
): KeyProbePorts {
	return {
		keychainHas: (service) =>
			new Promise<boolean>((resolve) => {
				try {
					execFile(
						"/usr/bin/security",
						["find-generic-password", "-s", service],
						{ timeout: 5_000 },
						(error) => resolve(error === null),
					);
				} catch {
					resolve(false);
				}
			}),
		fileStat: (path) => {
			try {
				return lstatSync(path);
			} catch {
				return undefined;
			}
		},
		environment,
	};
}

/** How to add the missing key, as a command to run (never the key). */
export function addKeyHint(
	claude: Pick<ClaudeConfig, "api_key_secret" | "api_key_env">,
): string | undefined {
	if (claude.api_key_secret !== undefined)
		return `pbpaste | devhub --tell secrets set ${claude.api_key_secret}`;
	if (claude.api_key_env !== undefined)
		return `set $${claude.api_key_env} in the environment DevHub starts in`;
	return undefined;
}
