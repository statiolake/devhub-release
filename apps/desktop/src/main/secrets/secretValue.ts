/**
 * A secret's value in main (`docs/secrets.md`): what the resolver returns
 * (`resolver.ts`), and what the person types, pipes in or imports, from
 * where main is given it, in a form that cannot be turned into text by
 * mistake.
 *
 * Its only state is a `#private` field. Every road to text — `toString`, a
 * template literal (`Symbol.toPrimitive`), `JSON.stringify` (`toJSON`),
 * `console.log` and `util.inspect` — gives the mask (`●●●● (12 文字)`), so a
 * value passed to a log line, an answer, an error or a notice by mistake is
 * masked, not leaked. Its text is in main's redaction set (`handedOut.ts`)
 * from when it is made, so a value read is masked on every road out of main
 * whoever read it. It crosses no IPC: structured clone copies own
 * properties only, and a `#private` field is not one, so a `SecretValue`
 * sent by mistake arrives as `{}`.
 *
 * It is read by one method, `reveal`, whose `reader` names the consumer. The
 * code that calls `reveal` is a short list the tests hold
 * (`secretValue.test.ts`): the delivery to a program (`secretLaunch.ts`, and
 * `exec.ts` for `secrets exec`'s stdin), the
 * extension broker's `secrets.get` (`main/extensions/secrets.ts`), the
 * browser's fill of a login (`main/browser/loginFill.ts`), ssh's askpass
 * and agent (`main/secrets/ssh/`), and DevHub's store (`putSecret`).
 */

import { inspect } from "node:util";

import { maskOf } from "../../model/redactions.js";
import { handedOut } from "./handedOut.js";

/** Who reads a value: the consumers `reveal` is called for. */
export type SecretReader =
	/** Written for a program DevHub starts: a file it reads and deletes (`placeSecret`), or its stdin (`exec.ts`). */
	| "program"
	/** Handed to an extension through the broker's `secrets.get`. */
	| "extension"
	/** Filled into a page's field by DevHub itself (`main/browser/loginFill.ts`). */
	| "fill"
	/**
	 * For ssh (`main/secrets/ssh/sshSecrets.ts`): a password or passphrase
	 * answered on ssh's pipe, or a private key read to sign in main.
	 */
	| "ssh"
	/** Written to DevHub's store, by `putSecret` alone. */
	| "store";

export class SecretValue {
	readonly #value: string;

	constructor(value: string) {
		if (value === "") throw new Error("a secret value is never empty");
		this.#value = value;
		handedOut.add(value);
	}

	/** How many characters it has: what the mask says, and nothing more. */
	get length(): number {
		return this.#value.length;
	}

	/** Whether `other` is the same value: asked without reading either. */
	equals(other: SecretValue): boolean {
		return this.#value === other.#value;
	}

	/** The value itself, for `reader`: the one way to read it. */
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
