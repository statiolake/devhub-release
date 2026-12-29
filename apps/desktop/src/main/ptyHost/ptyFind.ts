/**
 * The find bar's search of one terminal (`docs/terminal-mode.md`, "Find"):
 * over every row its view's engine keeps, history first, in slices, so the
 * output goes on between them. What the person reads is searched first, from
 * there up to the first row, and then what is under it, from the bottom up:
 * the matches at hand are there at once however long the history is. The
 * current match is the
 * search's: it is brought on screen when the person moves to it, and stays
 * on its text as the program writes and as the rows are numbered anew.
 */

import type { Clock } from "../../model/clock.js";
import { clamp } from "../../model/clamp.js";
import { ringPlace } from "../../model/ringPlace.js";
import { foundOnLine } from "../../model/terminalFind.js";
import {
	before,
	lineTop,
	sameCell,
	type Rows,
	type CellRange,
} from "../../model/terminalSelection.js";
import { SEARCH_SLICE_MS, type Search } from "../../model/find.js";
import type { PtyViewOptions, screenRows } from "./ptyView.js";
import type { VtPane } from "./vt/libghosttyVt.js";

export interface PtyFindPorts extends Pick<PtyViewOptions, "post"> {
	readonly engine: () => VtPane | undefined;
	readonly rows: typeof screenRows;
	/** Move the view by rows, down positive. */
	readonly scroll: (lines: number) => void;
	readonly clock: Pick<Clock, "after">;
	/**
	 * How long a search has taken is read here: a time that only goes on. The
	 * time of day can be set back under a slice, which would then hold every
	 * terminal of the host until the whole history is searched.
	 */
	readonly now: () => number;
}

/** How long the output rests before what it wrote is searched, at least. */
const SETTLE_MS = 250;
/** …and how much of the time a terminal that never rests is searched: one part in this many. */
const SHARE = 5;

/** Rows still to search, from `next` up to `top`; none once `next` is over it. */
interface Stretch {
	next: number;
	readonly top: number;
	/** Found in it so far, the lowest first. */
	readonly found: CellRange[];
}

/** The search under way. */
interface Run {
	readonly rows: Rows;
	/** From the last row the person saw up: searched first. */
	readonly above: Stretch;
	/** What is under it. */
	readonly below: Stretch;
	spent: number;
	/** What was found before still stands until this ends: the count does not blink as the program writes. */
	readonly again: boolean;
}

function stretchLeft({ above, below }: Run): Stretch | undefined {
	return [above, below].find((one) => one.next >= one.top);
}

/** Everything found so far, the lowest first. */
function foundIn({ above, below }: Run): readonly CellRange[] {
	return [...below.found, ...above.found];
}

export class PtyFind {
	readonly #ports: PtyFindPorts;
	readonly #searched: Search;
	#run: Run | undefined;
	/** The matches of the last search that ended, the lowest first. */
	#found: readonly CellRange[] = [];
	#current: CellRange | undefined;
	/**
	 * The last row the person saw when the bar began to look: a query's first
	 * match is the nearest above it, however far the ones before it went.
	 */
	#origin: number;
	/** This query's first match is not current yet. */
	#looking = true;
	#timer: (() => void) | undefined;
	#tookMs = 0;
	/** The program wrote while a search was under way. */
	#stale = false;
	#ended = false;

	constructor(ports: PtyFindPorts, search: Search, origin: number) {
		this.#ports = ports;
		this.#searched = search;
		this.#origin = origin;
		this.#search();
	}

	get origin(): number {
		return this.#origin;
	}

	/** Go to the next match (1) or the previous (-1), around the ends. */
	step(delta: 1 | -1): void {
		const found = this.#all();
		if (found.length === 0) return;
		const at = this.#index(found);
		// The lowest first: the next one down is the one before.
		const next = at === undefined ? 0 : ringPlace(at - delta, found.length);
		const match = found[next];
		if (match === undefined) return;
		this.#looking = false;
		this.#show(match);
		this.#say(this.#stands());
	}

	/**
	 * The program wrote: what is there now is searched once it rests.
	 * `shift`: how far the rows that were there are renumbered, the oldest
	 * having left the history.
	 */
	wrote(shift: number): void {
		this.#shift(shift);
		if (this.#run !== undefined) this.#stale = true;
		if (this.#timer !== undefined || this.#run !== undefined) return;
		this.#later(Math.max(SETTLE_MS, this.#tookMs * SHARE));
	}

	/** The rows are read anew, `shift` rows from where they were: searched at once. */
	renumbered(shift: number): void {
		this.#shift(shift);
		this.#clear();
		this.#run = undefined;
		this.#later(0);
	}

	end(): void {
		this.#ended = true;
		this.#clear();
		this.#run = undefined;
	}

	#clear(): void {
		this.#timer?.();
		this.#timer = undefined;
	}

	#later(ms: number): void {
		this.#timer = this.#ports.clock.after(ms, () => {
			this.#timer = undefined;
			this.#search();
		});
	}

	#shift(by: number): void {
		if (by === 0) return;
		const moved = ({ start, end }: CellRange): CellRange => ({
			start: { x: start.x, y: start.y + by },
			end: { x: end.x, y: end.y + by },
		});
		// The search under way goes on in the new numbers, its rows read anew.
		const run = this.#run;
		const engine = this.#ports.engine();
		if (run !== undefined && engine !== undefined) {
			const along = ({ next, top, found }: Stretch): Stretch => ({
				next: next + by,
				top: Math.max(0, top + by),
				found: found.map(moved),
			});
			this.#run = {
				...run,
				rows: this.#ports.rows(engine),
				above: along(run.above),
				below: along(run.below),
			};
		}
		this.#origin += by;
		if (this.#current !== undefined) this.#current = moved(this.#current);
		this.#found = this.#found.map(moved);
	}

	/** Whether what the last search found is what is shown: none is under way, or one that searches again what was written over. */
	#stands(): boolean {
		return this.#run === undefined || this.#run.again;
	}

	#all(): readonly CellRange[] {
		return this.#stands() ? this.#found : foundIn(this.#run!);
	}

	#index(found: readonly CellRange[]): number | undefined {
		const current = this.#current;
		if (current === undefined) return undefined;
		const at = found.findIndex(({ start }) => sameCell(start, current.start));
		return at < 0 ? undefined : at;
	}

	#search(): void {
		const engine = this.#ports.engine();
		if (engine === undefined || this.#ended) return;
		this.#stale = false;
		const rows = this.#ports.rows(engine);
		const last = engine.screenRows - 1;
		let middle = clamp(this.#origin, 0, last);
		// A line that wraps is searched whole.
		while (middle < last && rows.wrapped(middle)) middle++;
		this.#run = {
			rows,
			above: { next: middle, top: 0, found: [] },
			below: { next: last, top: middle + 1, found: [] },
			spent: 0,
			again: !this.#looking,
		};
		this.#slice();
	}

	#slice(): void {
		const run = this.#run;
		if (run === undefined || this.#ended) return;
		const began = this.#ports.now();
		let at = stretchLeft(run);
		while (at !== undefined && this.#ports.now() - began < SEARCH_SLICE_MS) {
			const top = lineTop(run.rows, at.next);
			const line = foundOnLine(
				run.rows,
				top,
				at.next,
				this.#searched.query,
				this.#searched,
			);
			at.found.push(...line.reverse());
			at.next = top - 1;
			at = stretchLeft(run);
		}
		run.spent += this.#ports.now() - began;
		const found = foundIn(run);
		if (at !== undefined) {
			if (!run.again) {
				this.#first(found, false);
				this.#say(false);
			}
			this.#timer = this.#ports.clock.after(0, () => {
				this.#timer = undefined;
				this.#slice();
			});
			return;
		}
		this.#run = undefined;
		this.#found = found;
		this.#tookMs = run.spent;
		if (this.#looking) this.#first(found, true);
		else this.#keep(found);
		this.#say(true);
		if (this.#stale) this.wrote(0);
	}

	/** A new query's first match: the nearest above where the person reads, else the nearest under it. */
	#first(found: readonly CellRange[], done: boolean): void {
		if (!this.#looking) return;
		const above = found.find(({ start }) => start.y <= this.#origin);
		if (above === undefined && !done) return;
		this.#looking = false;
		const match = above ?? found.at(-1);
		if (match === undefined) this.#current = undefined;
		else this.#show(match);
	}

	/** The current match is the one where it was, else the nearest above. */
	#keep(found: readonly CellRange[]): void {
		const at = this.#current?.start;
		if (at === undefined) return;
		this.#current =
			found.find(({ start }) => !before(at, start)) ?? found.at(-1);
	}

	/** Make `match` current and bring it on screen, to its middle when it is not. */
	#show(match: CellRange): void {
		this.#current = match;
		const engine = this.#ports.engine();
		if (engine === undefined) return;
		const { top } = engine.viewport;
		const { y } = match.start;
		if (y < top || match.end.y >= top + engine.rows)
			this.#ports.scroll(y - Math.floor(engine.rows / 2) - top);
	}

	#say(complete: boolean): void {
		const found = this.#all();
		const at = this.#index(found);
		this.#ports.post({
			kind: "found",
			total: found.length,
			complete,
			...(this.#current === undefined || at === undefined
				? {}
				: {
						current: { index: found.length - 1 - at, ...this.#current },
					}),
		});
	}
}
