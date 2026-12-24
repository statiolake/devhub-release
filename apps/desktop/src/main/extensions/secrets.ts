/**
 * An extension's secrets (`secrets.get`, `secrets.set`;
 * `docs/extensions.md`, "Secrets"): the value of the secret
 * reference the person mapped a declared slot to (`[extensions."o/r"]
 * secrets = { slot = "devhub://<namespace>/<name>" }`). The broker has
 * checked that the slot is declared for the calling part, that it is
 * mapped, and the per-host grant; this is the read, through the resolver
 * (`main/secrets/resolver.ts`), and the write, into DevHub's store, and
 * nothing else holds a value: no log line, no error and no page ever
 * carries one.
 */

import { secretRef, type SecretRef } from "../../model/secretRef.js";
import type { SecretResolver } from "../secrets/resolver.js";
import type { LoginBook } from "../secrets/logins.js";
import { storeSecret, type SecretStore } from "../secrets/secretStore.js";
import { SecretValue } from "../secrets/secretValue.js";

export class ExtensionSecrets {
	readonly #resolver: Pick<SecretResolver, "resolve" | "readable">;
	readonly #store: Pick<SecretStore, "set">;

	constructor(
		resolver: Pick<SecretResolver, "resolve" | "readable">,
		store: Pick<SecretStore, "set">,
		private readonly logins: Pick<LoginBook, "look">,
		/** A value was stored: whatever kept or probed it looks again. */
		private readonly changed: (ref: string) => void = () => undefined,
	) {
		this.#resolver = resolver;
		this.#store = store;
	}

	/** The value; none: DevHub's store holds none there yet. */
	async get(reference: unknown): Promise<string | undefined> {
		const ref = this.#ref(reference);
		// A reference DevHub cannot read is refused by the resolver, saying why.
		if (ref.scheme === "devhub" && !(await this.#resolver.readable(ref)))
			return undefined;
		const value = await this.#resolver.resolve(ref, "拡張機能のシークレット");
		return value.reveal("extension");
	}

	async set(reference: unknown, value: unknown): Promise<void> {
		if (typeof value !== "string" || value === "") {
			throw new Error("a secret is a non-empty text");
		}
		const ref = this.#ref(reference);
		if (ref.scheme !== "devhub")
			throw new Error(
				`the slot is mapped to ${ref.uri}, which DevHub does not write: map it to a reference of DevHub's own store (devhub://<namespace>/<name>) for the extension to set it`,
			);
		await storeSecret(this.#store, this.logins, ref, new SecretValue(value));
		this.changed(ref.uri);
	}

	#ref(reference: unknown): SecretRef {
		if (typeof reference !== "string") {
			throw new Error(
				"the slot is mapped to something that is not a secret reference",
			);
		}
		return secretRef(reference);
	}
}
