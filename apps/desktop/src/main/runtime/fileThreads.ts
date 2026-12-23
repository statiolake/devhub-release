/**
 * The reads and saves of this machine's files that DevHub does in its own
 * process, with a limit, and what keeps a disk that does not answer from
 * taking everything else with it.
 *
 * Node does every file call, and every look-up of a host's name, on four
 * threads. A call keeps its thread until the disk answers and nothing can
 * take it back: a read of a network drive whose server is gone can be let go
 * by whoever waits, and its thread is still gone. Four of them, which is one
 * file tried again three times, and no file of any disk is read or saved.
 *
 * So they have at most `HERE_AT_ONCE` of the four, held until the disk
 * answers and not until the wait is over. While ones that last hold all of
 * those, a further one is done by the command every other machine's is
 * (`readFileBy`, `listBy`, `saveFileBy`), a process of its own. A disk that
 * answers is then read and written as before, a little slower, and trying
 * again at one that does not takes no thread at all.
 */

import { OperationDeadline } from "../terminal/command.js";
import { portFailure } from "../terminal/ports.js";

/** Of Node's four file threads, how many reads and saves may have. */
export const HERE_AT_ONCE = 2;

/** One out for so long is not worth waiting behind: most are over in a few milliseconds. */
export const LASTS_AFTER_MS = 1_000;

/** What a read or a save under way here is given. */
export interface UnderWay {
	/** What is to come is now known to need `milliseconds` from here. */
	allow(milliseconds: number): void;
	/** Aborted once nobody waits for it: what it has not begun need not be. */
	readonly letGo: AbortSignal;
}

/**
 * `answer`, or a `timed_out` failure once `deadline` has passed without it.
 * What it says after that is dropped.
 */
export function beforeDeadline<T>(
	deadline: OperationDeadline,
	answer: Promise<T>,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		// Asked again when it rings: the limit may have moved (`allow`).
		const ring = () => {
			if (deadline.remaining > 0) timer = setTimeout(ring, deadline.remaining);
			else reject(portFailure("timed_out"));
		};
		let timer = setTimeout(ring, Math.max(0, deadline.remaining));
		answer
			.finally(() => {
				clearTimeout(timer);
			})
			.then(resolve, reject);
	});
}

export class FileThreads {
	/** Those whose thread is not free again, each with whether it lasts. */
	readonly #out = new Set<{ lasts: boolean }>();
	/** Those that wait for a thread: begun on one, or by command. */
	readonly #waiting: ((here: boolean) => void)[] = [];

	/**
	 * `here`'s answer, or `byCommand`'s when no thread is to be had. One that
	 * `here` has not given within `limitMs` is a `timed_out` failure, and what
	 * it says later is dropped. `byCommand` has its own limit.
	 */
	run<T>(
		limitMs: number,
		here: (underWay: UnderWay) => Promise<T>,
		byCommand: () => Promise<T>,
	): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const begin = (onThread: boolean) => {
				(onThread ? this.#begin(limitMs, here) : byCommand()).then(
					resolve,
					reject,
				);
			};
			if (this.#out.size < HERE_AT_ONCE) begin(true);
			else if (this.#allLast()) begin(false);
			else this.#waiting.push(begin);
		});
	}

	#allLast(): boolean {
		return [...this.#out].every((one) => one.lasts);
	}

	#begin<T>(
		limitMs: number,
		here: (underWay: UnderWay) => Promise<T>,
	): Promise<T> {
		const one = { lasts: false };
		this.#out.add(one);
		const lasting = setTimeout(() => {
			one.lasts = true;
			if (this.#allLast())
				for (const begin of this.#waiting.splice(0)) begin(false);
		}, LASTS_AFTER_MS);
		const deadline = OperationDeadline.in(limitMs);
		const letGo = new AbortController();
		const answer = here({
			allow: (milliseconds) => {
				deadline.allow(milliseconds);
			},
			letGo: letGo.signal,
		});
		const ended = () => {
			clearTimeout(lasting);
			this.#out.delete(one);
			this.#waiting.shift()?.(true);
		};
		answer.then(ended, ended);
		const waited = beforeDeadline(deadline, answer);
		waited.catch(() => {
			letGo.abort();
		});
		return waited;
	}
}
