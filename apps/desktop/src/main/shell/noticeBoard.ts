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
 * 3. A report with no `key` is an event: a new notice each time, but one said
 *    again as it is on screen (the same refused key pressed again: the same
 *    words, the same buttons) is that notice, said once more. It answers the
 *    press where it stands (`ToastWire.again`: it moves once, and its time
 *    starts anew), and is never a second copy.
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
 * 10. A standing note (`once`) is a fact that waits for nothing and may stand
 *    for good (a file DevHub does not read): it also stands where it belongs, a
 *    page of Settings or the Editor's status bar, so the notice only tells the
 *    person of it. It is on screen once for each state of its cause,
 *    whatever DevHub was restarted in between (`SaidStates`); said again in
 *    the same state it is `quiet` (rule 8), and in another it is on screen
 *    again, open already or not. `resolve` ends the cause, so what comes
 *    after is another; `withdraw` only takes the note down.
 *
 * 11. The facts one source knows are said whole (`standing`), as its
 *    conditions are: what is no longer among them is resolved, and one said
 *    again in the same words is no news. It is left as the person left it,
 *    put away or cleared from the history, until its words move. Unlike a
 *    condition, the person and the clock may take it off the screen, and it
 *    is in the history.
 *
 * The page that draws the notices (`toasts.html`) is told the ones on screen,
 * whole, whenever they change, and when it (re)starts listening. The
 * notification history (the title bar's bell, `Cmd+Q M`) is this list too,
 * newest first: every notice raised, an info as an error.
 */

import { sameList } from "../../model/sameList.js";
import type {
	NoticeTypedWire,
	ToastWire,
	NoticeHidden,
} from "../../ipc/notices.js";
import { failureText } from "../../model/failure.js";
import {
	copiedDetail,
	isOneLine,
	noticeLevelOf,
	type Notice,
	buttonOf,
	type NoticeAction,
	type NoticeButton,
	type NoticeLevel,
} from "../../model/notice.js";
import type { NotificationHistoryEntry } from "../../model/notificationHistory.js";
import type { NoticeJournal } from "../diagnostics/notices.js";
import { handedOut } from "../secrets/handedOut.js";
import { COPY_DETAIL_LABEL, RETRY_LABEL } from "../../model/noticeWords.js";
import { Refusal } from "../../model/refusal.js";

/** A button on a notice of the board's. */
export interface BoardAction extends NoticeAction {
	/** `typed`: what is in the notice's input, when this button is the one it is for. */
	readonly run: (typed?: NoticeTypedWire) => unknown;
	/** Pressing it leaves an event open: it did not answer the notice. */
	readonly keeps?: true;
	/** Pressing it puts the notice away, as its close does: 「今はしない」. */
	readonly leaves?: true;
}

/**
 * A failure's 「再試行」: `run` is the operation that failed, captured where it
 * failed, run again as it was. Only for an operation safe to run twice (it
 * reads, writes the same thing, or opens the same thing); one whose second
 * run could do something else offers none.
 */
export function retryAction(run: () => unknown): BoardAction {
	return { label: RETRY_LABEL, run };
}

/** How many notices are on screen at once; the older ones are in the history. */
export const NOTICE_STACK_LIMIT = 3;

/** What `report` takes: an event (no `key`), or a fact for as long as it holds (rules 1 to 3). */
export interface BoardNotice extends Notice<BoardAction> {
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
	/**
	 * It is a standing note (rule 10), and this is the state of its cause, in
	 * any text: on screen once for each. A fact's only (with `key`).
	 */
	readonly once?: string;
}

/** A fact among those its source says whole (rule 11). */
export type FactNotice = BoardNotice & { readonly key: string };

/** The states of the standing notes' causes the person was told (rule 10). */
export interface SaidStates {
	/** Whether what was last said under `key` was said in this state. */
	holds(key: string, state: string): boolean;
	keep(key: string, state: string): void;
	drop(key: string): void;
}

/** For this run alone. */
function saidThisRun(): SaidStates {
	const said = new Map<string, string>();
	return {
		holds: (key, state) => said.get(key) === state,
		keep: (key, state) => void said.set(key, state),
		drop: (key) => void said.delete(key),
	};
}

/**
 * A notice on screen exactly while its condition holds (rule 9): keyed by
 * the condition, so the same condition is the same notice as its words
 * move.
 */
export interface ConditionNotice extends Notice<BoardAction> {
	readonly key: string;
	/**
	 * What it is about is on screen now: it holds, and is not drawn. The
	 * same notice is drawn again when it is not (unless put away, rule 9).
	 */
	readonly inView?: true;
}

interface Entry {
	readonly id: number;
	readonly key: string | undefined;
	readonly at: number;
	/** What it says and offers; its buttons go as it closes. */
	said: Said;
	/** What the person putting it away means (rule 8). */
	putAway: (() => unknown) | undefined;
	/** There exactly while its condition holds (rule 9). */
	bound: boolean;
	/** Bound, and put away by the person: off screen while it holds. */
	away: boolean;
	open: boolean;
	shown: boolean;
	unread: boolean;
	/** How many times an event was said again while it was on screen (rule 3). */
	again: number;
}

/** A notice's content, whole: its level said, and its buttons, none or more. */
interface Said extends Notice<BoardAction> {
	readonly level: NoticeLevel;
	readonly actions: readonly BoardAction[];
}

function saidOf(notice: Notice<BoardAction>): Said {
	const { summary, detail, technical, input, actions = [] } = notice;
	return {
		summary,
		detail,
		technical,
		level: noticeLevelOf(notice),
		actions,
		input,
	};
}

/** Whether `a` and `b` are drawn alike. */
function sameWords(a: Said, b: Said): boolean {
	return (
		a.summary === b.summary && a.detail === b.detail && a.level === b.level
	);
}

/** Whether `a` says what `b` says: its words, and what the program said. */
function sameFact(a: Said, b: Said): boolean {
	return sameWords(a, b) && a.technical === b.technical;
}

/** Whether `a` is on screen as `b` is: its input and its buttons' labels too. */
function drawnAlike(a: Said, b: Said): boolean {
	return (
		sameFact(a, b) &&
		a.input?.label === b.input?.label &&
		a.input?.action === b.input?.action &&
		a.input?.remember === b.input?.remember &&
		a.actions.map((one) => one.label).join("\n") ===
			b.actions.map((one) => one.label).join("\n")
	);
}

/** Whether `a` would be drawn, and would act, as `b` does. */
function sameSaid(a: Said, b: Said): boolean {
	return (
		sameFact(a, b) &&
		a.input === undefined &&
		b.input === undefined &&
		// What a button does is a closure: the same one, or another act (a retry
		// is of the one operation that failed).
		sameList(a.actions, b.actions, (one, other) => one.run === other.run)
	);
}

/** One line, and no condition's: a newer one takes its place. */
function passing(entry: Entry): boolean {
	return !entry.bound && isOneLine(entry.said);
}

/** What kind of notice, for the journal: the key's first part. */
function codeOf(key: string | undefined): string {
	return key === undefined ? "event" : (key.split(":")[0] ?? key);
}

/** What an entry is in the journal, as it is raised and as it is retracted. */
const journalled = ({ key, id }: Pick<Entry, "key" | "id">) =>
	({
		code: codeOf(key),
		subject: "app",
		source: "main",
		identity: key ?? `#${String(id)}`,
	}) as const;

/** How many entries the history keeps; the oldest closed ones go first. */
export const NOTICE_HISTORY_LIMIT = 100;

export interface NoticeBoardOptions {
	/** The toasts or the history changed: tell the page, and the bell. */
	readonly changed: () => void;
	readonly journal: NoticeJournal;
	/** Put text on the clipboard: 「詳細をコピー」. */
	readonly copy: (text: string) => unknown;
	readonly clock?: () => number;
	/** Kept across restarts (`saidNotices.ts`); absent: for this run. */
	readonly said?: SaidStates;
}

export class NoticeBoard {
	readonly #entries: Entry[] = [];
	readonly #open = new Map<string, Entry>();
	/** The notices bound to conditions, by their source and key (rule 9). */
	readonly #bound = new Map<string, Map<string, Entry>>();
	/** The facts said whole, by their source and key, as last said (rule 11). */
	readonly #standing = new Map<string, ReadonlyMap<string, FactNotice>>();
	#nextId = 1;
	readonly #o: NoticeBoardOptions;
	readonly #said: SaidStates;

	constructor(options: NoticeBoardOptions) {
		this.#o = options;
		this.#said = options.said ?? saidThisRun();
	}

	/**
	 * Say it (see the rules above), masked: it is drawn, kept, journalled and
	 * copied (`secrets/handedOut.ts`). Returns the entry's id.
	 */
	report(notice: BoardNotice): number {
		const { key, putAway } = notice;
		const told = this.#told(key, notice.once);
		const quiet = told === "before" || notice.quiet === true;
		const said = handedOut.masked(saidOf(notice));
		const open = key === undefined ? undefined : this.#open.get(key);
		if (open !== undefined) {
			const alike = drawnAlike(open.said, said);
			open.said = said;
			open.putAway = putAway;
			if (told === "now") {
				open.unread = true;
				this.#show(open);
			}
			if (told === "now" || !alike) this.#o.changed();
			return open.id;
		}
		// Said again as it was: the entry it had is open again, where it is
		// in the history, rather than a second one.
		const again =
			key === undefined || !quiet
				? undefined
				: this.#entries.find(
						(each) => each.key === key && !each.open && !each.bound,
					);
		if (key !== undefined && again !== undefined) {
			again.said = said;
			again.putAway = putAway;
			again.open = true;
			again.unread = false;
			this.#open.set(key, again);
			this.#raised(again);
			this.#o.changed();
			return again.id;
		}
		const up =
			key === undefined
				? this.#entries.find(
						(each) =>
							each.key === undefined &&
							each.open &&
							each.shown &&
							sameSaid(each.said, said),
					)
				: undefined;
		if (up !== undefined) {
			up.again += 1;
			this.#raised(up);
			this.#o.changed();
			return up.id;
		}
		const entry = this.#added(key, said, {
			putAway: key === undefined ? undefined : putAway,
			bound: false,
			unread: !quiet,
		});
		if (key !== undefined) this.#open.set(key, entry);
		this.#raised(entry);
		if (!quiet) this.#show(entry);
		this.#trim();
		this.#o.changed();
		return entry.id;
	}

	/** A new entry of the history, the newest, open and not shown yet. */
	#added(
		key: string | undefined,
		said: Entry["said"],
		of: Pick<Entry, "putAway" | "bound" | "unread">,
	): Entry {
		const entry: Entry = {
			id: this.#nextId++,
			key,
			at: (this.#o.clock ?? Date.now)(),
			said,
			...of,
			away: false,
			open: true,
			shown: false,
			again: 0,
		};
		this.#entries.unshift(entry);
		return entry;
	}

	/**
	 * A standing note's state is told now, or was before; `undefined` for any
	 * other notice, which leaves what a note under its key had said: a file
	 * that broke and was mended has the entries it had.
	 */
	#told(
		key: string | undefined,
		state: string | undefined,
	): "now" | "before" | undefined {
		if (key === undefined || state === undefined) return undefined;
		if (this.#said.holds(key, state)) return "before";
		this.#said.keep(key, state);
		return "now";
	}

	/** It no longer holds: closed, off the screen, its actions gone. */
	resolve(key: string): void {
		this.#said.drop(key);
		this.withdraw(key);
	}

	/**
	 * Nobody is to be told of it here any more, though its cause stands (rule
	 * 10: the folder it is about was closed): `resolve`, and what was said of
	 * it is remembered.
	 */
	withdraw(key: string): void {
		const entry = this.#open.get(key);
		if (entry === undefined) return;
		this.#close(entry, "resolved");
		this.#o.changed();
	}

	/**
	 * The notices bound to conditions that `source` says hold now, its whole
	 * set (rule 9): one whose condition came is on screen, one still holding
	 * takes its words and buttons in place, one no longer said is gone. Masked
	 * as every notice is (`report`).
	 */
	conditions(source: string, notices: readonly ConditionNotice[]): void {
		const before = this.#bound.get(source) ?? new Map<string, Entry>();
		const now = new Map<string, Entry>();
		let changed = false;
		for (const notice of notices) {
			const said = handedOut.masked(saidOf(notice));
			const had = before.get(notice.key) ?? now.get(notice.key);
			if (had !== undefined) {
				if (!drawnAlike(had.said, said)) changed = true;
				had.said = said;
				const drawn = notice.inView !== true && !had.away;
				if (drawn !== had.shown) {
					if (drawn) this.#show(had);
					else had.shown = false;
					changed = true;
				}
				now.set(notice.key, had);
				continue;
			}
			const entry = this.#added(notice.key, said, {
				putAway: undefined,
				bound: true,
				unread: false,
			});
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
	 * The facts `source` says hold now, its whole set (rule 11): one no longer
	 * among them is resolved, one said again takes its buttons in place. One
	 * `quiet` is so as it comes: its words moving afterwards are news.
	 */
	standing(source: string, notices: readonly FactNotice[]): void {
		const before = this.#standing.get(source) ?? new Map<string, FactNotice>();
		const now = new Map(notices.map((notice) => [notice.key, notice]));
		if (now.size === 0) this.#standing.delete(source);
		else this.#standing.set(source, now);
		for (const key of before.keys()) if (!now.has(key)) this.resolve(key);
		for (const [key, notice] of now) {
			const had = before.get(key);
			if (had === undefined) {
				this.report(notice);
				continue;
			}
			if (!this.#open.has(key) && sameFact(saidOf(had), saidOf(notice)))
				continue;
			const { quiet: _came, ...said } = notice;
			this.report(said);
		}
	}

	/**
	 * Put a notice that is open back on screen, by its key or by the id
	 * `report` gave: the person arrived where it is the answer (a Tailscale
	 * sign-in, on going to its machine; a failure, on pressing what the system
	 * told them of it). One still on screen, or not open, is left as it is;
	 * but a fact of a set (rule 11) that was cleared from the history still
	 * holds, and is said again.
	 */
	again(of: string | number): void {
		if (typeof of === "string" && !this.#open.has(of)) {
			for (const set of this.#standing.values()) {
				const fact = set.get(of);
				if (fact !== undefined) this.report(fact);
			}
			return;
		}
		const entry = typeof of === "string" ? this.#open.get(of) : this.#entry(of);
		if (entry?.open !== true || entry.shown) return;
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

	#entry(id: number): Entry | undefined {
		return this.#entries.find((each) => each.id === id);
	}

	/** Whether a fact is standing under `key`. */
	holds(key: string): boolean {
		return this.#open.has(key);
	}

	/**
	 * Add an action to an entry that is still open, by the id `report` gave:
	 * for a caller that learns what to offer only after the failure was said.
	 */
	offer(id: number, action: BoardAction): void {
		const entry = this.#entry(id);
		if (entry === undefined || !entry.open) return;
		entry.said = { ...entry.said, actions: [...entry.said.actions, action] };
		this.#o.changed();
	}

	/**
	 * The person pressed action `index` of entry `id`, on its toast or in the
	 * history. What the action meets is said by whoever it calls; a rejection
	 * nobody caught is said here, as an event.
	 */
	act(id: number, index: number, typed?: NoticeTypedWire): "kept" | undefined {
		const entry = this.#entry(id);
		const action =
			entry?.open === true ? this.#actions(entry)[index] : undefined;
		if (entry === undefined || action === undefined) return undefined;
		const kept = action.keeps === true ? ("kept" as const) : undefined;
		entry.unread = false;
		if (entry.key === undefined && action.keeps !== true)
			this.#close(entry, "acted");
		this.#o.changed();
		if (action.leaves === true) this.hide(id, "person");
		let ran: unknown;
		try {
			ran = action.run(
				entry.said.input !== undefined &&
					entry.said.actions[entry.said.input.action] === action
					? typed
					: undefined,
			);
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
	hide(id: number, reason: NoticeHidden): void {
		const entry = this.#entry(id);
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
				technical: failureText(error),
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
		const entry = this.#entry(id);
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
				...this.#drawn(entry),
				...this.#input(entry),
				bound: entry.bound,
				...(entry.again === 0 ? {} : { again: entry.again }),
			}));
	}

	/** An entry as it is drawn, on screen and in the history. */
	#drawn(entry: Entry): Notice<NoticeButton> {
		const { summary, detail, level } = entry.said;
		return {
			summary,
			detail,
			level,
			actions: this.#actions(entry).map(buttonOf),
		};
	}

	/** An open entry's input, its button's index among the buttons drawn. */
	#input(entry: Entry): Pick<ToastWire, "input"> {
		const { input, actions } = entry.said;
		if (input === undefined || !entry.open) return {};
		const action = this.#actions(entry).indexOf(actions[input.action]!);
		return action < 0 ? {} : { input: { ...input, action } };
	}

	/** The notification history, newest first. */
	history(): NotificationHistoryEntry[] {
		return this.#entries
			.filter((entry) => !entry.bound)
			.map((entry) => ({
				id: entry.id,
				at: entry.at,
				...this.#drawn(entry),
				unread: entry.unread,
			}));
	}

	/** How many entries the person has not seen: the bell's count. */
	unread(): number {
		return this.#entries.filter((entry) => entry.unread && !entry.bound).length;
	}

	/**
	 * An entry's buttons while it is open: 「詳細をコピー」 where there is more
	 * to copy than is drawn, then its own, the notice's answer last.
	 */
	#actions(entry: Entry): readonly BoardAction[] {
		if (!entry.open) return [];
		const { said } = entry;
		const detail = copiedDetail(said);
		if (detail === undefined) return said.actions;
		return [
			{
				label: COPY_DETAIL_LABEL,
				copies: true,
				keeps: true,
				run: () => this.#o.copy(detail),
			},
			...said.actions,
		];
	}

	/**
	 * On screen, making room: a one-line info takes the place of the one
	 * before it (answers do not pile up), and past the stack's limit the
	 * oldest that the time would take anyway goes to the history.
	 */
	#show(entry: Entry): void {
		entry.shown = true;
		if (passing(entry))
			for (const other of this.#entries)
				if (other !== entry && other.shown && passing(other))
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

	#raised(entry: Entry): void {
		const { summary, detail, technical, level } = entry.said;
		this.#o.journal.raised({
			...journalled(entry),
			// An info's detail may quote the person's own words (a message
			// removed): those are not the log's.
			reason: technical ?? (level === "info" ? undefined : detail) ?? summary,
		});
	}

	#close(entry: Entry, reason: string): void {
		entry.open = false;
		entry.shown = false;
		entry.said = { ...entry.said, actions: [] };
		if (entry.key !== undefined) this.#open.delete(entry.key);
		this.#o.journal.retracted({
			...journalled(entry),
			reason,
		});
	}

	#actionFailed(action: BoardAction, error: unknown): void {
		const summary = `${action.label}を実行できませんでした。`;
		// A refusal's words are for the person; any other's are the program's.
		this.report(
			error instanceof Refusal
				? { summary, detail: error.shown }
				: {
						summary,
						technical: failureText(error),
					},
		);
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
