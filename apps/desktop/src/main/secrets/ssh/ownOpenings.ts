/**
 * When DevHub's own ssh may put a question to the person: while they wait on
 * the host's opening, until they refuse one (`docs/secrets.md`, "SSH").
 */

import { HoldCounts } from "../../holdCounts.js";
import type { SshOpening } from "../../runtime/ssh.js";

export class OwnOpenings {
	/** By host. */
	readonly #openings = new Map<
		string,
		{ asks: () => boolean; again: boolean; unasked: boolean }
	>();
	/** How many questions stand now, by host. */
	readonly #standing = new HoldCounts<string>();
	/** The hosts whose question the person refused. */
	readonly #declined = new Set<string>();

	/**
	 * `SshRuntimeSecrets.opening`. A command on a connection already open has no
	 * opening, so it asks nothing.
	 */
	opening(host: string, asks: () => boolean): SshOpening {
		const entry = { asks, again: false, unasked: false };
		this.#openings.set(host, entry);
		return {
			standing: () => this.#standing.has(host),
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

	askAgain(host: string): void {
		this.#declined.delete(host);
	}

	/**
	 * The opening goes without the answer, so the host's Workspaces say that it
	 * needs one, with the button that asks again (`needsPersonFailure`).
	 */
	refuse(host: string): void {
		this.#declined.add(host);
		this.wentWithout(host);
	}

	refused(host: string): boolean {
		return this.#declined.has(host);
	}

	/** An opening it may not be asked in goes `unasked`. */
	mayAsk(host: string): boolean {
		const opening = this.#openings.get(host);
		if (opening === undefined) return false;
		if (!this.#declined.has(host) && opening.asks()) return true;
		opening.unasked = true;
		return false;
	}

	runAgain(host: string): void {
		const opening = this.#openings.get(host);
		if (opening !== undefined) opening.again = true;
	}

	wentWithout(host: string): void {
		const opening = this.#openings.get(host);
		if (opening !== undefined) opening.unasked = true;
	}

	async stands<T>(host: string, act: () => Promise<T>): Promise<T> {
		this.#standing.hold(host);
		try {
			return await act();
		} finally {
			this.#standing.letGo(host);
		}
	}
}
