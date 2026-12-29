/**
 * What the system hands DevHub to open — a `devhub:` link
 * (`openFromUrl.ts`), a document (`openFromFinder.ts`) — and the thing that
 * opens it once it exists. A launch by either delivers it before `ready`,
 * before there is a model or a window to put it in: it waits, in order.
 *
 * One at a time: opening one selects, and maybe reopens an Agent; the next is
 * a question about what is selected after it. A link a page of DevHub's own
 * lets go of (`externalLinks.ts`) waits for no other: one may stand as a
 * question to the person.
 *
 * Free of Electron, so the queue is what the test reads.
 */

import { inTurn, turnsOver, type Turns } from "../../model/inTurn.js";

/** Open one. */
export type Open = (what: string) => Promise<unknown>;

/** Say that something from outside was not opened, where DevHub says such things. */
export type ReportFailure = (error: unknown) => void;

export class EarlyOpens {
	readonly #waiting: string[] = [];
	#open: Open | undefined;
	#report: ReportFailure | undefined;
	/** The opens, one after another. */
	readonly #opens: Turns<this> = new Map();

	/** How many wait for DevHub to be ready. For the test. */
	get queued(): number {
		return this.#waiting.length;
	}

	/** The system asked for this. */
	offer(what: string): void {
		this.#waiting.push(what);
		this.#drain();
	}

	/**
	 * DevHub is ready: opens everything that waited, and all that comes after.
	 * Once: a second opener would be a second rule for where a thing lands.
	 */
	answerWith(open: Open, report: ReportFailure): void {
		if (this.#open)
			throw new Error("DevHub already has something answering these opens");
		this.#open = open;
		this.#report = report;
		this.#drain();
	}

	/** Everything offered so far has been opened (or refused). For the test. */
	settled(): Promise<void> {
		return turnsOver(this.#opens, this);
	}

	#drain(): void {
		const open = this.#open;
		const report = this.#report;
		if (!open || !report) return;
		for (const what of this.#waiting.splice(0)) {
			void inTurn(this.#opens, this, async () => {
				try {
					await open(what);
				} catch (error) {
					// Nothing above asked: it came from another app, which has
					// stopped listening. The next is still opened.
					report(error);
				}
			});
		}
	}
}
