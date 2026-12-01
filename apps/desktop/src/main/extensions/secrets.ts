/**
 * An extension's secrets (`secrets.get`, `secrets.set`;
 * `docs/editor-extensions.md`, "Secrets"; XT11): DevHub's secret store, by
 * the name the person mapped a declared slot to (`[extensions."o/r"] secrets
 * = { slot = "name" }`). The broker has checked that the slot is declared
 * for the calling part, that it is mapped, and the per-host grant; this is
 * the read and the write, and nothing else holds a value: no log line, no
 * error and no page ever carries one.
 */

import { isSecretName, type SecretStore } from "../secrets/secretStore.js";

export class ExtensionSecrets {
	readonly #store: Pick<SecretStore, "get" | "set" | "label">;

	constructor(store: Pick<SecretStore, "get" | "set" | "label">) {
		this.#store = store;
	}

	get(name: unknown): Promise<string | undefined> {
		return this.#store.get(this.#named(name));
	}

	set(name: unknown, value: unknown): Promise<void> {
		if (typeof value !== "string" || value === "") {
			throw new Error("a secret is a non-empty text");
		}
		return this.#store.set(this.#named(name), value);
	}

	#named(name: unknown): string {
		if (typeof name !== "string" || !isSecretName(name)) {
			throw new Error(
				"the slot is mapped to something that is not a secret name",
			);
		}
		return name;
	}
}
