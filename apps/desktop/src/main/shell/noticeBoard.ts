/**
 * Every notice DevHub raises, owned by main: the one entry, and the one list.
 *
 * `report` says something to the person; `resolve` says it no longer holds.
 * There is nothing else to learn:
 *
 * 1. A report with a `key` that is open raises no new toast. It updates the
 *    words and the actions of the entry in place. That is the level trigger:
 *    a sweep that fails on every pass is one toast while it fails.
 * 2. `resolve(key)` closes the entry. The next report under that key is a new
 *    toast: it recurred.
 * 3. A report with no `key` is an event: always a new toast, and it closes
 *    when it leaves the screen.
 * 4. A toast leaves the screen when its time is up (`general.notice_seconds`;
 *    never for one that `stays`), when the person puts it away (×, Escape,
 *    `Cmd+Q D`), or when it closes. Leaving the screen never closes a keyed
 *    entry: it stays open in the notification history with its actions, so
 *    its 再試行 still works after the toast faded.
 * 5. An action is a closure held here, in main. Pressing it runs it. One that
 *    fails is reported in its turn (an action's own failure is never
 *    swallowed); a caller whose retry fails again reports under the same key,
 *    which is still open, so nothing flickers. An event's toast closes once
 *    its action was pressed: the person acted on it.
 *
 * The page that draws the toasts (`toasts.html`) is told the toasts on screen,
 * whole, whenever they change, and when it (re)starts listening: a toast
 * raised while it reloads is drawn once it is back. The notification history
 * (the title bar's bell, `Cmd+Q M`) is this list too, newest first.
 */

import type { ToastWire } from "../../ipc/contract.js";
import type { NoticeJournal } from "../diagnostics/notices.js";

/** A button on a notice: its words, and what pressing it does, in main. */
export interface NoticeAction {
	readonly label: string;
	readonly run: () => unknown;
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

/** What `report` takes. */
export interface Notice {
	/**
	 * The fact it is about, for as long as it holds: present, one toast while
	 * it stands (rules 1 and 2); absent, an event (rule 3). A failure raised
	 * in a loop has one.
	 */
	readonly key?: string;
	/** What happened, in a sentence. */
	readonly summary: string;
	/** Why, in the cause's own words. */
	readonly detail?: string;
	/** The buttons; the first is the primary one (a 再試行 is just an action). */
	readonly actions?: readonly NoticeAction[];
	/**
	 * `info` is not a failure — a link copied, a build under way — and is
	 * drawn as a status rather than an alert. `error` when absent.
	 */
	readonly level?: "error" | "info";
	/** Never hides by itself: a sign-in waiting on the person. */
	readonly stays?: boolean;
}

/** One line of the notification history, newest first. */
export interface NoticeHistoryEntry {
	readonly id: number;
	readonly at: number;
	readonly summary: string;
	readonly detail?: string;
	readonly level: "error" | "info";
	/** Still holds: its first action can be pressed from the history. */
	readonly open: boolean;
	/** The first action's label, while it is open. */
	readonly action?: string;
	readonly unread: boolean;
}

interface Entry {
	readonly id: number;
	readonly key: string | undefined;
	readonly at: number;
	summary: string;
	detail: string | undefined;
	actions: readonly NoticeAction[];
	level: "error" | "info";
	stays: boolean;
	open: boolean;
	shown: boolean;
	unread: boolean;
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
	readonly clock?: () => number;
}

export class NoticeBoard {
	readonly #entries: Entry[] = [];
	readonly #open = new Map<string, Entry>();
	#nextId = 1;
	readonly #o: NoticeBoardOptions;

	constructor(options: NoticeBoardOptions) {
		this.#o = options;
	}

	/** Say it (see the rules above). Returns the entry's id. */
	report(notice: Notice): number {
		const key = notice.key;
		const open = key === undefined ? undefined : this.#open.get(key);
		if (open !== undefined) {
			open.summary = notice.summary;
			open.detail = notice.detail;
			open.actions = notice.actions ?? [];
			open.level = notice.level ?? "error";
			open.stays = notice.stays === true;
			this.#o.changed();
			return open.id;
		}
		const entry: Entry = {
			id: this.#nextId++,
			key,
			at: (this.#o.clock ?? Date.now)(),
			summary: notice.summary,
			detail: notice.detail,
			actions: notice.actions ?? [],
			level: notice.level ?? "error",
			stays: notice.stays === true,
			open: true,
			shown: true,
			unread: true,
		};
		this.#entries.unshift(entry);
		if (key !== undefined) this.#open.set(key, entry);
		this.#o.journal.raised({
			code: codeOf(key),
			subject: "app",
			source: "main",
			identity: key ?? `#${String(entry.id)}`,
			reason: notice.detail ?? notice.summary,
		});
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
	 * Put the toast of a standing fact back on screen: the person arrived
	 * where it is the answer (a Tailscale sign-in, on going to its machine).
	 * One still on screen, or nothing standing, is left as it is.
	 */
	again(key: string): void {
		const entry = this.#open.get(key);
		if (entry === undefined || entry.shown) return;
		entry.shown = true;
		this.#o.changed();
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
	act(id: number, index: number): void {
		const entry = this.#entries.find((each) => each.id === id);
		const action = entry?.open === true ? entry.actions[index] : undefined;
		if (entry === undefined || action === undefined) return;
		entry.unread = false;
		if (entry.key === undefined) this.#close(entry, "acted");
		this.#o.changed();
		let ran: unknown;
		try {
			ran = action.run();
		} catch (error: unknown) {
			this.#actionFailed(action, error);
			return;
		}
		if (ran instanceof Promise)
			ran.catch((error: unknown) => {
				this.#actionFailed(action, error);
			});
	}

	/** Its time ran out, or the person put it away: off the screen. */
	hide(id: number, reason: "timeout" | "person"): void {
		const entry = this.#entries.find((each) => each.id === id);
		if (entry === undefined || !entry.shown) return;
		if (reason === "person") entry.unread = false;
		if (entry.key === undefined) this.#close(entry, reason);
		else entry.shown = false;
		this.#o.changed();
	}

	/** `Cmd+Q D`: the newest toast on screen, put away. */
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

	/** The history was opened: everything in it seen. */
	readAll(): void {
		let changed = false;
		for (const entry of this.#entries) {
			if (!entry.unread) continue;
			entry.unread = false;
			changed = true;
		}
		if (changed) this.#o.changed();
	}

	/** The toasts on screen, oldest first (the newest is drawn last). */
	toasts(): ToastWire[] {
		return this.#entries
			.filter((entry) => entry.shown)
			.reverse()
			.map((entry) => ({
				id: entry.id,
				summary: entry.summary,
				...(entry.detail === undefined ? {} : { detail: entry.detail }),
				level: entry.level,
				actions: entry.actions.map((action) => action.label),
				stays: entry.stays,
			}));
	}

	/** The notification history, newest first. */
	history(): NoticeHistoryEntry[] {
		return this.#entries.map((entry) => {
			const action = entry.open ? entry.actions[0]?.label : undefined;
			return {
				id: entry.id,
				at: entry.at,
				summary: entry.summary,
				...(entry.detail === undefined ? {} : { detail: entry.detail }),
				level: entry.level,
				open: entry.open,
				...(action === undefined ? {} : { action }),
				unread: entry.unread,
			};
		});
	}

	/** How many entries the person has not seen: the bell's count. */
	unread(): number {
		return this.#entries.filter((entry) => entry.unread).length;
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
			summary: `「${action.label}」を完了できませんでした。`,
			detail: error instanceof Error ? error.message : String(error),
		});
	}

	#trim(): void {
		// The oldest closed entry first; one that still stands is kept.
		for (
			let index = this.#entries.length - 1;
			index >= 0 && this.#entries.length > NOTICE_HISTORY_LIMIT;
			index -= 1
		)
			if (!this.#entries[index]?.open) this.#entries.splice(index, 1);
	}
}
