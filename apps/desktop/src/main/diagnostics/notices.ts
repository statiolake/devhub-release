/**
 * Every time an app-scoped notice goes up or comes down, written down once.
 *
 * A notice that flickers is the one kind of bug a report cannot carry. The
 * person sees a sentence appear and vanish ten times a second; by the time
 * they have read it, it is gone, and the only record DevHub kept was the
 * telemetry line's `event` and `code` — which says a notice happened, not that
 * it happened two hundred times in twenty seconds, and never says who raised
 * it. So a report from another machine said "it flickers" and there was
 * nothing to answer it with.
 *
 * This is the answer: one line per transition, at the one place a notice is
 * published, naming the four things that identify a flicker — which notice
 * (`code`), what it is about (`subject`), what raised it (`source`), and what
 * makes two of them the same notice (`id`). A stack of those lines *is* the
 * diagnosis: the same `id` raised over and over is a source that will not stop
 * talking, and two `id`s alternating is an identity that is not stable across
 * an episode, which is the remove-and-add the eye reads as a blink.
 *
 * # The fingerprint
 *
 * Lines alone still need somebody to count them. The one thing a reader
 * actually wants — "this identity went up more than three times in a second" —
 * is worked out here and logged with the *stack of the caller*, which is the
 * only record of which raising site is doing it. Once a second at most, so the
 * log of a flicker is not itself a flicker.
 *
 * # One entry, one raise and one retract
 *
 * Every notice is raised once and retracted once at main's notice board
 * (`main/shell/noticeBoard.ts`): a fact that stands is one entry while it
 * stands, its words updated in place, so a raise here is news and the same
 * `id` raised again is a source resolving and reporting it over and over, or
 * an event said again while it was on screen (a key pressed again).
 */

import type { Mutable } from "../../model/mutable.js";
import { MINUTE_MS } from "../../model/clock.js";
import { RollingTally } from "./rollingTally.js";

const A_SECOND = 1_000;

/** How many raises of one identity inside a second counts as flickering. */
const FLICKER_THRESHOLD = 3;

/** What happened to a notice. */
export type NoticeTransition = "raise" | "retract";

/**
 * One notice going up or coming down.
 *
 * `subject` is what it is about — the application itself, or one machine — and
 * `source` is what said so. They are two different questions and a log that
 * conflated them could not tell "the reconciler keeps raising this" from "this
 * host keeps failing".
 */
export interface NoticeEvent {
	/** What kind of notice: `BoardNotice.kind`, else its key, or `event`. */
	readonly code: string;
	readonly subject: string;
	readonly source: string;
	/** What makes two notices the same notice: its key, or its entry. */
	readonly identity: string;
	/** Why this happened, in DevHub's own words. */
	readonly reason: string;
}

export interface NoticeCount {
	readonly raised: number;
	readonly retracted: number;
}

export interface NoticesReading {
	/** Raises and retractions in the last minute, by notice code. */
	readonly lastMinute: Readonly<Record<string, NoticeCount>>;
	/** Identities that went up faster than a person can read, recently. */
	readonly flickering: readonly string[];
}

export interface NoticeJournalOptions {
	readonly clock?: () => number;
	/** Where a line goes. The main log, unless a test is reading it. */
	readonly write?: (line: string) => void;
	/** Where the flicker fingerprint comes from. */
	readonly stack?: () => string;
}

export class NoticeJournal {
	/**
	 * The four counts a reading is made of, each in fixed memory and none of
	 * them pruned on read — see `rollingTally.ts` for why that matters more
	 * than it sounds. Keyed by notice code, except the flicker pair, which is
	 * keyed by identity because a flicker is a property of an identity.
	 */
	readonly #raises: RollingTally;
	readonly #retractions: RollingTally;
	/** Raises of one identity, at the resolution a flicker is judged at. */
	readonly #raisedRecently: RollingTally;
	/** Identities reported as flickering, which is what a reading lists. */
	readonly #reportedFlickering: RollingTally;
	/** The same, over a second, which is what rate-limits the report. */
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

	/** A notice went up. */
	raised(event: NoticeEvent): void {
		this.#note("raise", event);
		this.#fingerprint(event);
	}

	/** A notice came down: resolved, put away, or acted on. */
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
		// Once a second at most: a flicker logged at the flicker's own rate is
		// a second flicker, and it buries the stack that says where the first
		// one comes from.
		if (this.#reportedJustNow.count(event.identity) > 0) return;
		this.#reportedJustNow.record(event.identity);
		this.#reportedFlickering.record(event.identity);
		this.#write(
			`[devhub] notice flickering id=${event.identity} raised=${String(raised)} within=1s raised-by=${this.#stack()}`,
		);
	}
}
