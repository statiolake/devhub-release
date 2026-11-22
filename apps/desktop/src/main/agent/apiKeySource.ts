/**
 * Where Claude's API key is, said without it (`docs/claude-billing.md`).
 *
 * The settings name it: an item of DevHub's secret store
 * (`main/secrets/secretStore.ts`: the Keychain on macOS, a 0600 file
 * elsewhere), or an environment variable. The SDK backend reads it from
 * there itself, into the SDK's `env` option only (`sdkBridgeMain.ts`).
 */

import type { ClaudeConfig } from "../../model/config.js";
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
 * - the file: there, 0600 (as the bridge insists), and not empty;
 * - the variable: set, and not blank.
 */
export interface KeyProbePorts {
	/** `security`'s exit: 0, the item is there. Its output is never read. */
	readonly keychainHas: (service: string) => boolean;
	readonly fileStat: (
		path: string,
	) => { readonly mode: number; readonly size: number } | undefined;
	readonly environment: Readonly<Record<string, string | undefined>>;
}

export function keyReadable(
	source: ApiKeySource,
	ports: KeyProbePorts,
): boolean {
	try {
		switch (source.kind) {
			case "keychain":
				return ports.keychainHas(source.service);
			case "file": {
				const stat = ports.fileStat(source.path);
				return stat !== undefined && (stat.mode & 0o077) === 0 && stat.size > 0;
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
		const readable = keyReadable(source, this.ports);
		this.#last = { key, at: now, readable };
		const said = this.#said;
		this.#said = { key, readable };
		if (said !== undefined && said.key === key && said.readable !== readable)
			this.changed?.();
		return readable;
	}

	/** Forget the answer: the bridge just failed to read the key, or one was stored. */
	invalidate(): void {
		this.#last = undefined;
	}
}

/** The probe's ports on this Mac. */
export function localKeyProbePorts(
	execFileSync: (
		file: string,
		args: readonly string[],
		options: { readonly stdio: "ignore"; readonly timeout: number },
	) => unknown,
	statSync: (path: string) => { readonly mode: number; readonly size: number },
	environment: Readonly<Record<string, string | undefined>> = process.env,
): KeyProbePorts {
	return {
		keychainHas: (service) => {
			try {
				execFileSync(
					"/usr/bin/security",
					["find-generic-password", "-s", service],
					{ stdio: "ignore", timeout: 5_000 },
				);
				return true;
			} catch {
				return false;
			}
		},
		fileStat: (path) => {
			try {
				const stat = statSync(path);
				return { mode: stat.mode, size: stat.size };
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
