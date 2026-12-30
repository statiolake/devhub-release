/**
 * A secret's value in main, in a form that cannot be turned into text by
 * mistake (`docs/secrets.md`, "Where a value goes"): its only state is a
 * `#private` field, which structured clone does not copy, and every road to
 * text gives the mask. The code that calls `reveal` is a short list the tests
 * hold (`secretValue.test.ts`).
 */

import { inspect } from "node:util";

import { maskOf } from "../../model/redactions.js";
import { handedOut } from "./handedOut.js";

export type SecretReader =
	/** A file it reads and deletes (`placeSecret`), or its stdin (`exec.ts`). */
	| "program"
	| "extension"
	| "fill"
	/**
	 * A password or passphrase answered on ssh's pipe, or a private key read to
	 * sign in main.
	 */
	| "ssh"
	| "store";

export class SecretValue {
	readonly #value: string;

	constructor(value: string) {
		if (value === "") throw new Error("a secret value is never empty");
		this.#value = value;
		handedOut.add(value);
	}

	get length(): number {
		return this.#value.length;
	}

	/** Whether `other` is the same value: asked without reading either. */
	equals(other: SecretValue): boolean {
		return this.#value === other.#value;
	}

	reveal(reader: SecretReader): string {
		void reader;
		return this.#value;
	}

	toString(): string {
		return maskOf(this.#value.length);
	}

	toJSON(): string {
		return maskOf(this.#value.length);
	}

	[Symbol.toPrimitive](): string {
		return maskOf(this.#value.length);
	}

	[inspect.custom](): string {
		return maskOf(this.#value.length);
	}
}
