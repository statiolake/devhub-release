/**
 * Every time an app-scoped notice goes up or comes down, written down once, at
 * the one place a notice is published. A sentence that appears and vanishes ten
 * times a second is gone before the person has read it, so a report can only
 * say "it flickers".
 *
 * The lines are the diagnosis. The same `id` raised over and over is a source
 * resolving and reporting a fact again and again, or an event said again while
 * it was on screen (a key pressed again): a fact that stands is one entry while
 * it stands (`main/shell/noticeBoard.ts`). Two `id`s alternating is an identity
 * that is not stable across an episode, which is the remove-and-add the eye
 * reads as a blink.
 */

import type { Mutable } from "../../model/mutable.js";
import { MINUTE_MS } from "../../model/clock.js";
import { RollingTally } from "./rollingTally.js";

const A_SECOND = 1_000;

/** Raises of one identity inside a second. */
const FLICKER_THRESHOLD = 3;

export type NoticeTransition = "raise" | "retract";

/**
 * `subject` is what the notice is about (the application itself, or one
 * machine) and `source` what said so: "the reconciler keeps raising this" and
 * "this host keeps failing" are two different things.
 */
export interface NoticeEvent {
	/** What kind of notice: `BoardNotice.kind`, else its key, or `event`. */
	readonly code: string;
	readonly subject: string;
	readonly source: string;
	/** What makes two notices the same notice: its key, or its entry. */
	readonly identity: string;
	readonly reason: string;
}

export interface NoticeCount {
	readonly raised: number;
	readonly retracted: number;
}

export interface NoticesReading {
	/** By notice code. */
	readonly lastMinute: Readonly<Record<string, NoticeCount>>;
	/** Identities that flickered in the last minute. */
	readonly flickering: readonly string[];
}

export interface NoticeJournalOptions {
	readonly clock?: () => number;
	readonly write?: (line: string) => void;
	/**
	 * Says who raised a notice that flickers: the only record of which site is
	 * doing it.
	 */
	readonly stack?: () => string;
}

export class NoticeJournal {
	/** By notice code; the rest are by identity. */
	readonly #raises: RollingTally;
	readonly #retractions: RollingTally;
	readonly #raisedRecently: RollingTally;
	readonly #reportedFlickering: RollingTally;
	/** The same over a second, which rate-limits the report. */
	readonly #reportedJustNow: RollingTally;
	readonly #clock: () => number;
	readonly #write: (line: string) => void;
	readonly #stack: () => string;

	constructor(options: NoticeJournalOptions = {}) {
		this.#clock = options.clock ?? Date.now;
		const clock = this.#clock;
		this.#raises = new RollingTally(MINUTE_MS, undefined, clock);
		this.#retractions = new RollingTally(MINUTE_MS, undefined, clock);
		// Four buckets over the second the threshold is stated in: fine enough
		// that a burst is not split across the edge, coarse enough to be free.
		this.#raisedRecently = new RollingTally(A_SECOND, 4, clock);
		this.#reportedFlickering = new RollingTally(MINUTE_MS, undefined, clock);
		this.#reportedJustNow = new RollingTally(A_SECOND, 4, clock);
		this.#write =
			options.write ??
			((line) => {
				console.error(line);
			});
		this.#stack =
			options.stack ?? (() => new Error("notice raised").stack ?? "");
	}

	raised(event: NoticeEvent): void {
		this.#note("raise", event);
		this.#fingerprint(event);
	}

	/** Resolved, put away, or acted on. */
	retracted(event: NoticeEvent): void {
		this.#note("retract", event);
	}

	reading(): NoticesReading {
		const lastMinute: Record<string, Mutable<NoticeCount>> = {};
		const count = (code: string) =>
			(lastMinute[code] ??= { raised: 0, retracted: 0 });
		for (const [code, raised] of this.#raises.totals()) {
			count(code).raised = raised;
		}
		for (const [code, retracted] of this.#retractions.totals()) {
			count(code).retracted = retracted;
		}
		return {
			lastMinute,
			flickering: [...this.#reportedFlickering.totals().keys()].sort(),
		};
	}

	#note(transition: NoticeTransition, event: NoticeEvent): void {
		if (transition === "retract") this.#retractions.record(event.code);
		else this.#raises.record(event.code);
		this.#write(
			`[devhub] notice ${transition} code=${event.code} subject=${event.subject} source=${event.source} id=${event.identity} reason=${event.reason}`,
		);
	}

	#fingerprint(event: NoticeEvent): void {
		this.#raisedRecently.record(event.identity);
		const raised = this.#raisedRecently.count(event.identity);
		if (raised <= FLICKER_THRESHOLD) return;
		// Once a second at most: a flicker logged at its own rate buries the stack
		// that says where it comes from.
		if (this.#reportedJustNow.count(event.identity) > 0) return;
		this.#reportedJustNow.record(event.identity);
		this.#reportedFlickering.record(event.identity);
		this.#write(
			`[devhub] notice flickering id=${event.identity} raised=${String(raised)} within=1s raised-by=${this.#stack()}`,
		);
	}
}
