/**
 * Every notice DevHub raises, owned by main: the one entry, and the one list.
 *
 * `report` says something to the person; `resolve` says it no longer holds.
 * Everything about how a notice behaves is decided here, never where it is
 * raised:
 *
 * 1. A report with a `key` that is open raises no new notice. It updates the
 *    words and the actions of the entry in place. That is the level trigger:
 *    a sweep that fails on every pass is one notice while it fails.
 * 2. `resolve(key)` closes the entry. The next report under that key is a new
 *    notice: it recurred.
 * 3. A report with no `key` is an event: always a new notice.
 * 4. A notice leaves the screen when its time is up (`general.notice_seconds`),
 *    an error as an info. It also leaves when the person puts it away (×,
 *    Escape, `Cmd+Q Shift+D`), when a newer one needs its place (at most
 *    `NOTICE_STACK_LIMIT` on screen; a one-line info replaces the one before
 *    it), or when it closes.
 * 5. Leaving the screen closes nothing: the entry is in the notification
 *    history with the same words and the same buttons, pressable there for
 *    as long as the fact holds. An event closes once one of its actions was
 *    pressed (the person acted on it); a fact when it is resolved.
 * 6. An action is a closure held here, in main. Pressing it runs it. One that
 *    fails is reported in its turn (an action's own failure is never
 *    swallowed); a caller whose retry fails again reports under the same key,
 *    which is still open, so nothing flickers.
 * 7. What the program itself said about a failure (`technical`) is not a
 *    sentence for the person: it goes to the journal, and the notice offers
 *    「詳細をコピー」 for a bug report (a one-line info has no buttons).
 *
 * 8. A fact may say what putting it away means to who said it (`putAway`:
 *    a page's notice the page lets the person close). It runs when the
 *    person puts the toast away (×, Escape, `Cmd+Q Shift+D`) or clears the
 *    history while it stands; the time running out is not the person.
 *    A fact said again that the person has already seen said (`quiet`, a
 *    page's notice declared again as it was) is not drawn on screen again:
 *    the entry it had in the history is open again, or, gone from it, a new
 *    one is kept there, read.
 *
 * 9. A notice bound to a condition (`conditions`) is apart from all of the
 *    above: it is there exactly while its condition holds, never put away
 *    by the clock or a newer one, and it is not an entry of the history (it
 *    is never missed, and a condition that comes and goes would fill it).
 *    Each source says its whole set, a pure function of its facts, whenever
 *    they move; a notice is keyed by its condition. One that shows progress
 *    (a build under way, a sign-in waiting on the person) is one of these.
 *    It is drawn while it holds, but while what it is about is in front of
 *    the person (`inView`) and once the person put it away (×, Escape,
 *    `Cmd+Q Shift+D`): put away, it stays away for as long as its condition
 *    holds, and a condition that holds again is a new notice, on screen.
 *
 * The page that draws the notices (`toasts.html`) is told the ones on screen,
 * whole, whenever they change, and when it (re)starts listening. The
 * notification history (the title bar's bell, `Cmd+Q M`) is this list too,
 * newest first: every notice raised, an info as an error.
 */

import type { NoticeLevel, ToastWire } from "../../ipc/contract.js";

export type { NoticeLevel };
import type { NoticeJournal } from "../diagnostics/notices.js";
import { COPY_DETAIL_LABEL } from "../../model/noticeWords.js";

/** A button on a notice: its words, and what pressing it does, in main. */
export interface NoticeAction {
	readonly label: string;
	readonly run: () => unknown;
	/** Pressing it leaves an event open: it did not answer the notice. */
	readonly keeps?: true;
}

/** The one label of an action that runs the failed operation again. */
export const RETRY_LABEL = "再試行";

/**
 * A failure's 「再試行」: `run` is the operation that failed, captured where it
 * failed, run again as it was. Only for an operation safe to run twice (it
 * reads, writes the same thing, or opens the same thing); one whose second
 * run could do something else offers none.
 */
export function retryAction(run: () => unknown): NoticeAction {
	return { label: RETRY_LABEL, run };
}

/**
 * The levels, said once. `error`: something failed. `info`: what DevHub has
 * to say that is not already on screen (an answer the person asked for, a
 * result elsewhere, something under way). A level is the notice's mark and
 * nothing else: both arrive, leave and are kept alike.
 */
export const NOTICE_LEVELS = [
	"error",
	"info",
] as const satisfies readonly NoticeLevel[];

/** How many notices are on screen at once; the older ones are in the history. */
export const NOTICE_STACK_LIMIT = 3;

interface NoticeWords {
	/** What happened, in a sentence, in the person's terms. */
	readonly summary: string;
	/** Why, and the one thing to do, in the person's terms. */
	readonly detail?: string;
	/**
	 * The program's own words about it (an exception's message, a tool's
	 * output): never drawn, journaled, and offered as 「詳細をコピー」.
	 */
	readonly technical?: string;
	/** The buttons, in reading order: the notice's own answer is the last. */
	readonly actions?: readonly NoticeAction[];
	/** `error` when absent. */
	readonly level?: NoticeLevel;
}

/** What `report` takes: an event (no `key`), or a fact for as long as it holds (rules 1 to 3). */
export interface Notice extends NoticeWords {
	readonly key?: string;
	/**
	 * What the person putting it away means (rule 8): run once, as they
	 * do. A fact's only (with `key`).
	 */
	readonly putAway?: () => unknown;
	/**
	 * Already seen said, as it is (rule 8): its entry in the history is open
	 * again (or a new one kept there), neither drawn nor unread. An update
	 * of one open is as ever.
	 */
	readonly quiet?: true;
}

/**
 * A notice on screen exactly while its condition holds (rule 9): keyed by
 * the condition, so the same condition is the same notice as its words
 * move. An info unless it says otherwise.
 */
export interface ConditionNotice extends NoticeWords {
	readonly key: string;
	/**
	 * What it is about is on screen now: it holds, and is not drawn. The
	 * same notice is drawn again when it is not (unless put away, rule 9).
	 */
	readonly inView?: true;
}

/** One line of the notification history, newest first: what the notice was. */
export interface NoticeHistoryEntry {
	readonly id: number;
	readonly at: number;
	readonly summary: string;
	readonly detail?: string;
	readonly level: NoticeLevel;
	/** Its buttons' labels, as on the notice; none once it closed. */
	readonly actions: readonly string[];
	readonly unread: boolean;
}

interface Entry {
	readonly id: number;
	readonly key: string | undefined;
	readonly at: number;
	summary: string;
	detail: string | undefined;
	actions: readonly NoticeAction[];
	technical: string | undefined;
	level: NoticeLevel;
	/** What the person putting it away means (rule 8). */
	putAway: (() => unknown) | undefined;
	/** There exactly while its condition holds (rule 9). */
	bound: boolean;
	/** Bound, and put away by the person: off screen while it holds. */
	away: boolean;
	open: boolean;
	shown: boolean;
	unread: boolean;
}

/** An info with nothing but its summary: drawn in one line. */
function oneLine(entry: Entry): boolean {
	return (
		entry.level === "info" &&
		!entry.bound &&
		entry.detail === undefined &&
		entry.actions.length === 0
	);
}

/** What kind of notice, for the journal: the key's first part. */
function codeOf(key: string | undefined): string {
	return key === undefined ? "event" : (key.split(":")[0] ?? key);
}

/** How many entries the history keeps; the oldest closed ones go first. */
export const NOTICE_HISTORY_LIMIT = 100;

export interface NoticeBoardOptions {
	/** The toasts or the history changed: tell the page, and the bell. */
	readonly changed: () => void;
	readonly journal: NoticeJournal;
	/** Put text on the clipboard: 「詳細をコピー」. */
	readonly copy: (text: string) => unknown;
	readonly clock?: () => number;
}

export class NoticeBoard {
	readonly #entries: Entry[] = [];
	readonly #open = new Map<string, Entry>();
	/** The notices bound to conditions, by their source and key (rule 9). */
	readonly #bound = new Map<string, Map<string, Entry>>();
	#nextId = 1;
	readonly #o: NoticeBoardOptions;

	constructor(options: NoticeBoardOptions) {
		this.#o = options;
	}

	/** Say it (see the rules above). Returns the entry's id. */
	report(notice: Notice): number {
		const key = notice.key;
		const level = notice.level ?? "error";
		const open = key === undefined ? undefined : this.#open.get(key);
		if (open !== undefined) {
			open.summary = notice.summary;
			open.detail = notice.detail;
			open.technical = notice.technical;
			open.actions = notice.actions ?? [];
			open.level = level;
			open.putAway = notice.putAway;
			this.#o.changed();
			return open.id;
		}
		// Said again as it was: the entry it had is open again, where it is
		// in the history, rather than a second one.
		const again =
			key === undefined || notice.quiet !== true
				? undefined
				: this.#entries.find(
						(each) => each.key === key && !each.open && !each.bound,
					);
		if (key !== undefined && again !== undefined) {
			again.summary = notice.summary;
			again.detail = notice.detail;
			again.technical = notice.technical;
			again.actions = notice.actions ?? [];
			again.level = level;
			again.putAway = notice.putAway;
			again.open = true;
			again.unread = false;
			this.#open.set(key, again);
			this.#o.journal.raised({
				code: codeOf(key),
				subject: "app",
				source: "main",
				identity: key,
				reason: notice.technical ?? notice.detail ?? notice.summary,
			});
			this.#o.changed();
			return again.id;
		}
		const entry: Entry = {
			id: this.#nextId++,
			key,
			at: (this.#o.clock ?? Date.now)(),
			summary: notice.summary,
			detail: notice.detail,
			technical: notice.technical,
			actions: notice.actions ?? [],
			level,
			putAway: key === undefined ? undefined : notice.putAway,
			bound: false,
			away: false,
			open: true,
			shown: false,
			unread: notice.quiet !== true,
		};
		this.#entries.unshift(entry);
		if (key !== undefined) this.#open.set(key, entry);
		this.#o.journal.raised({
			code: codeOf(key),
			subject: "app",
			source: "main",
			identity: key ?? `#${String(entry.id)}`,
			reason: notice.technical ?? notice.detail ?? notice.summary,
		});
		if (notice.quiet !== true) this.#show(entry);
		this.#trim();
		this.#o.changed();
		return entry.id;
	}

	/** It no longer holds: closed, off the screen, its actions gone. */
	resolve(key: string): void {
		const entry = this.#open.get(key);
		if (entry === undefined) return;
		this.#close(entry, "resolved");
		this.#o.changed();
	}

	/**
	 * The notices bound to conditions that `source` says hold now, its whole
	 * set (rule 9): one whose condition came is on screen, one still holding
	 * takes its words and buttons in place, one no longer said is gone.
	 */
	conditions(source: string, notices: readonly ConditionNotice[]): void {
		const before = this.#bound.get(source) ?? new Map<string, Entry>();
		const now = new Map<string, Entry>();
		let changed = false;
		for (const notice of notices) {
			const words = {
				summary: notice.summary,
				detail: notice.detail,
				technical: notice.technical,
				actions: notice.actions ?? [],
				level: notice.level ?? ("info" as const),
			};
			const had = before.get(notice.key) ?? now.get(notice.key);
			if (had !== undefined) {
				if (
					had.summary !== words.summary ||
					had.detail !== words.detail ||
					had.level !== words.level ||
					had.actions.map((one) => one.label).join("\n") !==
						words.actions.map((one) => one.label).join("\n")
				)
					changed = true;
				Object.assign(had, words);
				const drawn = notice.inView !== true && !had.away;
				if (drawn !== had.shown) {
					if (drawn) this.#show(had);
					else had.shown = false;
					changed = true;
				}
				now.set(notice.key, had);
				continue;
			}
			const entry: Entry = {
				id: this.#nextId++,
				key: notice.key,
				at: (this.#o.clock ?? Date.now)(),
				...words,
				putAway: undefined,
				bound: true,
				away: false,
				open: true,
				shown: false,
				unread: false,
			};
			this.#entries.unshift(entry);
			if (notice.inView !== true) this.#show(entry);
			now.set(notice.key, entry);
			changed = true;
		}
		for (const [key, entry] of before) {
			if (now.has(key)) continue;
			entry.open = false;
			entry.shown = false;
			this.#entries.splice(this.#entries.indexOf(entry), 1);
			changed = true;
		}
		if (now.size === 0) this.#bound.delete(source);
		else this.#bound.set(source, now);
		if (changed) this.#o.changed();
	}

	/**
	 * Put the notice of a standing fact back on screen: the person arrived
	 * where it is the answer (a Tailscale sign-in, on going to its machine).
	 * One still on screen, or nothing standing, is left as it is.
	 */
	again(key: string): void {
		const entry = this.#open.get(key);
		if (entry === undefined || entry.shown) return;
		entry.unread = false;
		this.#show(entry);
		this.#o.changed();
	}

	/**
	 * Clear the history: every entry that is not on screen goes, and a fact
	 * among them is closed, so that it is said anew if it is reported again.
	 */
	clear(): void {
		const gone = this.#entries.filter((entry) => !entry.shown);
		if (gone.length === 0) return;
		const putAway: (() => unknown)[] = [];
		for (const entry of gone) {
			if (entry.open && entry.putAway !== undefined)
				putAway.push(entry.putAway);
			if (entry.open) this.#close(entry, "cleared");
			this.#entries.splice(this.#entries.indexOf(entry), 1);
		}
		this.#o.changed();
		for (const run of putAway) this.#putAway(run);
	}

	/** Whether a fact is standing under `key`. */
	holds(key: string): boolean {
		return this.#open.has(key);
	}

	/**
	 * Add an action to an entry that is still open, by the id `report` gave:
	 * for a caller that learns what to offer only after the failure was said.
	 */
	offer(id: number, action: NoticeAction): void {
		const entry = this.#entries.find((each) => each.id === id);
		if (entry === undefined || !entry.open) return;
		entry.actions = [...entry.actions, action];
		this.#o.changed();
	}

	/**
	 * The person pressed action `index` of entry `id`, on its toast or in the
	 * history. What the action meets is said by whoever it calls; a rejection
	 * nobody caught is said here, as an event.
	 */
	act(id: number, index: number): "kept" | undefined {
		const entry = this.#entries.find((each) => each.id === id);
		const action =
			entry?.open === true ? this.#actions(entry)[index] : undefined;
		if (entry === undefined || action === undefined) return undefined;
		const kept = action.keeps === true ? ("kept" as const) : undefined;
		entry.unread = false;
		if (entry.key === undefined && action.keeps !== true)
			this.#close(entry, "acted");
		this.#o.changed();
		let ran: unknown;
		try {
			ran = action.run();
		} catch (error: unknown) {
			this.#actionFailed(action, error);
			return undefined;
		}
		if (ran instanceof Promise)
			ran.catch((error: unknown) => {
				this.#actionFailed(action, error);
			});
		return kept;
	}

	/**
	 * Its time ran out, or the person put it away: off the screen. One
	 * bound to a condition is not the clock's, and the person's stays away
	 * while its condition holds (rule 9).
	 */
	hide(id: number, reason: "timeout" | "person"): void {
		const entry = this.#entries.find((each) => each.id === id);
		if (entry === undefined || !entry.shown) return;
		if (entry.bound && reason === "timeout") return;
		if (entry.bound) entry.away = true;
		if (reason === "person") entry.unread = false;
		entry.shown = false;
		this.#o.changed();
		if (reason === "person" && entry.open && entry.putAway !== undefined)
			this.#putAway(entry.putAway);
	}

	/** Run what putting a fact away means; its failure is said in its turn. */
	#putAway(run: () => unknown): void {
		const failed = (error: unknown): void => {
			this.report({
				summary: "通知を閉じられませんでした。",
				technical: error instanceof Error ? error.message : String(error),
			});
		};
		try {
			const ran = run();
			if (ran instanceof Promise) ran.catch(failed);
		} catch (error: unknown) {
			failed(error);
		}
	}

	/** `Cmd+Q Shift+D`: the newest toast on screen, put away. */
	dismissNewest(): void {
		const newest = this.#entries.find((each) => each.shown);
		if (newest !== undefined) this.hide(newest.id, "person");
	}

	/** The pointer or the keyboard reached a toast. */
	seen(id: number): void {
		const entry = this.#entries.find((each) => each.id === id);
		if (entry === undefined || !entry.unread) return;
		entry.unread = false;
		this.#o.changed();
	}

	/**
	 * The history was opened: everything in it is seen, and what was on
	 * screen leaves it, since the history shows the same notice with the same
	 * buttons and the two would lie one over the other.
	 */
	readAll(): void {
		let changed = false;
		for (const entry of this.#entries) {
			if (entry.bound || (!entry.unread && !entry.shown)) continue;
			entry.unread = false;
			entry.shown = false;
			changed = true;
		}
		if (changed) this.#o.changed();
	}

	/** The notices on screen, oldest first (the newest is drawn last). */
	toasts(): ToastWire[] {
		return this.#entries
			.filter((entry) => entry.shown)
			.reverse()
			.map((entry) => ({
				id: entry.id,
				summary: entry.summary,
				...(entry.detail === undefined ? {} : { detail: entry.detail }),
				level: entry.level,
				actions: this.#actions(entry).map((action) => action.label),
				bound: entry.bound,
			}));
	}

	/** The notification history, newest first. */
	history(): NoticeHistoryEntry[] {
		return this.#entries
			.filter((entry) => !entry.bound)
			.map((entry) => ({
				id: entry.id,
				at: entry.at,
				summary: entry.summary,
				...(entry.detail === undefined ? {} : { detail: entry.detail }),
				level: entry.level,
				actions: this.#actions(entry).map((action) => action.label),
				unread: entry.unread,
			}));
	}

	/** How many entries the person has not seen: the bell's count. */
	unread(): number {
		return this.#entries.filter((entry) => entry.unread && !entry.bound).length;
	}

	/**
	 * An entry's buttons while it is open: 「詳細をコピー」 for one that has
	 * the program's own words (but a one-line info, which has no buttons),
	 * then its own, the notice's answer last.
	 */
	#actions(entry: Entry): readonly NoticeAction[] {
		if (!entry.open) return [];
		const technical = entry.technical;
		if (technical === undefined || oneLine(entry)) return entry.actions;
		return [
			{
				label: COPY_DETAIL_LABEL,
				keeps: true,
				run: () =>
					this.#o.copy(
						[entry.summary, entry.detail, technical]
							.filter((part) => part !== undefined && part !== "")
							.join("\n"),
					),
			},
			...entry.actions,
		];
	}

	/**
	 * On screen, making room: a one-line info takes the place of the one
	 * before it (answers do not pile up), and past the stack's limit the
	 * oldest that the time would take anyway goes to the history.
	 */
	#show(entry: Entry): void {
		entry.shown = true;
		if (oneLine(entry))
			for (const other of this.#entries)
				if (other !== entry && other.shown && oneLine(other))
					other.shown = false;
		const shown = this.#entries.filter((each) => each.shown);
		for (
			let index = shown.length - 1;
			index >= 0 &&
			this.#entries.filter((each) => each.shown).length > NOTICE_STACK_LIMIT;
			index -= 1
		) {
			const oldest = shown[index];
			if (oldest !== undefined && oldest !== entry && !oldest.bound)
				oldest.shown = false;
		}
	}

	#close(entry: Entry, reason: string): void {
		entry.open = false;
		entry.shown = false;
		entry.actions = [];
		if (entry.key !== undefined) this.#open.delete(entry.key);
		this.#o.journal.retracted({
			code: codeOf(entry.key),
			subject: "app",
			source: "main",
			identity: entry.key ?? `#${String(entry.id)}`,
			reason,
		});
	}

	#actionFailed(action: NoticeAction, error: unknown): void {
		this.report({
			summary: `${action.label}を実行できませんでした。`,
			technical: error instanceof Error ? error.message : String(error),
		});
	}

	#trim(): void {
		// The oldest closed entry first, then the oldest event off the screen;
		// a fact that still stands and what is on screen are kept.
		for (const spared of [
			(entry: Entry) => entry.open,
			(entry: Entry) =>
				entry.bound || entry.shown || (entry.open && entry.key !== undefined),
		])
			for (
				let index = this.#entries.length - 1;
				index >= 0 && this.#entries.length > NOTICE_HISTORY_LIMIT;
				index -= 1
			) {
				const entry = this.#entries[index];
				if (entry === undefined || spared(entry)) continue;
				if (entry.open) this.#close(entry, "trimmed");
				this.#entries.splice(index, 1);
			}
	}
}
