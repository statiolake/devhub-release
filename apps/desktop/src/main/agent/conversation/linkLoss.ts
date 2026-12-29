/**
 * Whether a conversation's link to its host is lost, and for how long it is
 * followed again before it is given up on.
 *
 * Following again after a lost link does not take the loss away: it stands,
 * with its reason, until the attempt gets past where it failed
 * (`recovered`). So however slowly an attempt fails, the reading stays the
 * one lost, and is told again only when its reason changes.
 *
 * Lost is retried for as long as it is not plainly for good: the same kind of
 * failure `LOST_ATTEMPTS` times running, or for `LOST_FOR_MS` over at least
 * `LOST_MIN_ATTEMPTS`, is given up on (`HostGaveUp`). A machine whose sign-in
 * stands (`sign_in_failed`) is not: it lasts until the person signs in again,
 * which is no failure of the link's to count, and the attempt that follows it
 * then — the latch answers each one at once, asking nobody — is the one that
 * finds the host.
 */

import { failureText } from "../../../model/failure.js";
import type { HostLinkFailure, HostLinkFailureCode } from "./hostFailure.js";
import { HostGaveUp } from "./reading.js";

/**
 * How long a lost link is followed again before it is given up on: the same
 * kind of failure this many times running — at a round's pace, a third of a
 * second here to a few seconds on another machine, so a minute or more of a
 * link that fails at once — …
 */
const LOST_ATTEMPTS = 60;
/**
 * … or for this long, over at least `LOST_MIN_ATTEMPTS` (a read the machine
 * does not answer takes `HOST_READ_TIMEOUT_MS` an attempt), so that one failure after a
 * gap with no attempts (a Mac asleep) is not taken for five minutes of them.
 */
const LOST_FOR_MS = 5 * 60_000;
const LOST_MIN_ATTEMPTS = 5;

export class LinkLoss {
	#failure: HostLinkFailure | undefined;
	/**
	 * The failures of following again since it last got past where it failed:
	 * of which kind, how many running, since when.
	 */
	#run:
		| {
				readonly code: HostLinkFailureCode;
				readonly attempts: number;
				readonly since: number;
		  }
		| undefined;

	/** Why the link is lost, if it is. */
	get failure(): HostLinkFailure | undefined {
		return this.#failure;
	}

	/** Following starts afresh: nothing is lost, and nothing is counted. */
	clear(): void {
		this.#failure = undefined;
		this.#run = undefined;
	}

	/** Following again got past where the link was lost. True when it was lost until now. */
	recovered(): boolean {
		const run = this.#run;
		const lost = this.#failure;
		this.clear();
		if (lost === undefined) return false;
		console.info(
			`[devhub] a GUI Agent's host is read again, after ${String(run?.attempts ?? 1)} failed attempt(s): ${lost.message}`,
		);
		return true;
	}

	/**
	 * The link failed, at `now`: said in the log when it is new or its reason
	 * changed. What the reading says is then `changed` or the `same`; or it is
	 * given up on, which clears it.
	 */
	failed(
		failure: HostLinkFailure,
		now: number,
	): "changed" | "same" | HostGaveUp {
		const before = this.#failure;
		const run =
			this.#run?.code === failure.code
				? { ...this.#run, attempts: this.#run.attempts + 1 }
				: { code: failure.code, attempts: 1, since: now };
		this.#run = run;
		if (
			failure.code !== "sign_in_failed" &&
			(run.attempts >= LOST_ATTEMPTS ||
				(run.attempts >= LOST_MIN_ATTEMPTS && now - run.since >= LOST_FOR_MS))
		) {
			this.clear();
			return new HostGaveUp(
				failure,
				run.attempts,
				Math.round((now - run.since) / 1000),
			);
		}
		this.#failure = failure;
		if (before?.message === failure.message) return "same";
		console.warn(
			`[devhub] a GUI Agent's host cannot be read (attempt ${String(run.attempts)}; DevHub follows it again each round): ${failureText(failure)}`,
		);
		return "changed";
	}
}
