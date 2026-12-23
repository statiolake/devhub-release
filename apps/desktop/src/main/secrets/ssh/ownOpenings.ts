/**
 * The openings of DevHub's own ssh to a host, as its askpass sees them:
 * whether the person waits on one, so may be asked (`docs/secrets.md`,
 * "SSH"), what of theirs stands before them, and the hosts they refused.
 */

import { Listeners } from "../../../model/listeners.js";
import type { SshOpening } from "../../runtime/ssh.js";

export class OwnOpenings {
	/**
	 * The openings of DevHub's own ssh, by host (`opening`): whether the
	 * person waits on it now, whether the askpass took something from
	 * them that only another ssh can use (`again`: a key opened), and
	 * whether it went without what only they can give (`unasked`).
	 */
	readonly #openings = new Map<
		string,
		{ asks: () => boolean; again: boolean; unasked: boolean }
	>();
	/** How many questions of DevHub's own ssh stand now, by host. */
	readonly #standing = new Map<string, number>();
	/** The hosts whose question the person refused: not asked again by itself. */
	readonly #declined = new Set<string>();
	readonly #declinedListeners = new Listeners<() => void>();

	/**
	 * DevHub's own ssh opens `host`'s connection now (`SshRuntime`'s
	 * `#connect`). `asks`: whether the person waits on it, read when the
	 * askpass has something to ask; an opening DevHub runs for itself
	 * never asks, and neither does a command on a connection already open
	 * (no opening stands then). See `SshOpening`.
	 */
	opening(host: string, asks: () => boolean): SshOpening {
		const entry = { asks, again: false, unasked: false };
		this.#openings.set(host, entry);
		return {
			standing: () => (this.#standing.get(host) ?? 0) > 0,
			again: () => {
				const was = entry.again;
				entry.again = false;
				return was;
			},
			unasked: () => entry.unasked,
			end: () => {
				if (this.#openings.get(host) === entry) this.#openings.delete(host);
			},
		};
	}

	/**
	 * The hosts whose question the person refused: DevHub's own ssh does
	 * not ask for them again until `askAgain`.
	 */
	declined(): readonly string[] {
		return [...this.#declined];
	}

	/** Hear every change of `declined`. Returns how to stop. */
	onDeclined(listener: () => void): () => void {
		return this.#declinedListeners.add(listener);
	}

	/** The person's "ask again" for `host`: its next opening asks. */
	askAgain(host: string): void {
		if (!this.#declined.delete(host)) return;
		this.#tell();
	}

	/** The person refused a question of `host`'s ssh. */
	refuse(host: string): void {
		this.#declined.add(host);
		this.#tell();
	}

	/** Whether the person refused a question of `host`'s ssh. */
	refused(host: string): boolean {
		return this.#declined.has(host);
	}

	#tell(): void {
		this.#declinedListeners.tell();
	}

	/**
	 * Whether a question of `host`'s ssh may be put to the person now: they
	 * wait on its opening, and have not refused one. An opening it may not be
	 * goes `unasked`.
	 */
	mayAsk(host: string): boolean {
		const opening = this.#openings.get(host);
		if (opening === undefined) return false;
		if (!this.#declined.has(host) && opening.asks()) return true;
		opening.unasked = true;
		return false;
	}

	/** The person gave what only another ssh to `host` can use. */
	runAgain(host: string): void {
		const opening = this.#openings.get(host);
		if (opening !== undefined) opening.again = true;
	}

	/** `host`'s ssh went without what only the person can give. */
	wentWithout(host: string): void {
		const opening = this.#openings.get(host);
		if (opening !== undefined) opening.unasked = true;
	}

	/** `act`, while which a question of DevHub's own ssh to `host` stands before the person. */
	async stands<T>(host: string, act: () => Promise<T>): Promise<T> {
		this.#standing.set(host, (this.#standing.get(host) ?? 0) + 1);
		try {
			return await act();
		} finally {
			const left = (this.#standing.get(host) ?? 1) - 1;
			if (left <= 0) this.#standing.delete(host);
			else this.#standing.set(host, left);
		}
	}
}
