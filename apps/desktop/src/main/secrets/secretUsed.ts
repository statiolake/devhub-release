/**
 * When each secret was last used (`docs/secrets.md`, "The Settings page"):
 * `<state>/secret-uses.json`, a reference and a time, never a value. The one
 * reader of secrets says each use (`resolver.ts`), whatever it was for; the
 * page draws it. A reference used before this file knew of it has no time,
 * and the page says it is not known.
 */

import type { FileSaid } from "../storage/fileSaid.js";
import { KeptFile } from "../storage/keptFile.js";
import {
	eachRead,
	JsonShapeRefused,
	type LeaveOut,
	recordForm,
} from "../storage/jsonFile.js";

const USES = recordForm(1, "uses");
/** Uses within this of the last one written are the same use, for a person. */
const GRAIN_MS = 60_000;

function decode(value: unknown, leaveOut: LeaveOut): Map<string, number> {
	return new Map(
		eachRead(
			Object.entries(USES.body(value) as Record<string, unknown>),
			leaveOut,
			([ref]) => `${ref} を最後に使った日時`,
			([ref, at]) => {
				if (typeof at !== "number")
					throw new JsonShapeRefused("it is not a time");
				return [ref, at];
			},
		),
	);
}

export class SecretUsed {
	readonly #uses: KeptFile<Map<string, number>>;
	readonly #now: () => number;

	constructor(path: string, now: () => number = Date.now) {
		this.#now = now;
		this.#uses = new KeptFile(path, {
			empty: new Map(),
			decode,
			text: (uses) => USES.text(Object.fromEntries(uses)),
			lost: "シークレットを最後に使った日時の記録は空から始めます",
		});
	}

	/** Why the file was set aside when it was read, for the person. */
	get refused(): FileSaid | undefined {
		return this.#uses.refused;
	}

	/** `ref`'s value was handed out for use. */
	used(ref: string): void {
		const now = this.#now();
		const last = this.#uses.value.get(ref);
		if (last !== undefined && now >= last && now - last < GRAIN_MS) return;
		this.#uses.value.set(ref, now);
		// The use goes on whether or not it could be written: the file says so.
		this.#uses.changedAtOnce();
	}

	/** When `ref` was last used, in epoch ms; undefined: not known. */
	last(ref: string): number | undefined {
		return this.#uses.value.get(ref);
	}

	/** `ref` is gone from the store: so is what was known of its use. */
	forget(ref: string): void {
		if (this.#uses.value.delete(ref)) this.#uses.changedAtOnce();
	}
}
