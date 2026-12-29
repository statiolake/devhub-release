/**
 * The states main tells its pages (`State`, `ipc/calls.ts`): what each is now
 * is said once, by its answer (`answerCalls`), and whoever moves it says only
 * that it changed (`changed`). So no value is handed along with a change: it
 * is read as main's turn ends, once however often it moved in it, and goes to
 * every page that listens and heard something else last.
 *
 * A page listens from its asking until it is gone or starts over: the
 * document that comes asks again, and is told it as it stands by then.
 */

import { onDocumentGone } from "./pageDocument.js";
import { isRecord } from "../model/record.js";
import type { State } from "../ipc/calls.js";
import { InvariantViolation } from "../model/invariant.js";
import { Listeners } from "../model/listeners.js";
import { pagesClosed } from "./shell/lifecycle.js";
import type { RegionInstance } from "./shell/regionInstances.js";

/** What a state says, and that as JSON, to tell it from what was said last. */
interface Said {
	readonly value: unknown;
	readonly json: string;
}

/**
 * Who listens: a page, or one region of the window's document, which begins
 * when main makes it and is gone when main ends it, and is told through its
 * document (`shell/regionInstances.ts`).
 */
type StatePage = Electron.WebContents | RegionInstance;

/** A page that listens to a state. */
interface Listener {
	readonly page: StatePage;
	/** How the state stands for this one, where each has its own. */
	readonly own: (() => unknown) | undefined;
	/** What it heard last. */
	json: string | undefined;
}

/** What sends a page its messages with whatever else a turn says to it (`shell/documentOutbox.ts`). */
export interface StateOutbox {
	/**
	 * Say it once as the turn ends, `read` then; `undefined` is nothing to say.
	 * `to`: the region of the document it is said to, by its instance.
	 */
	state(channel: string, read: () => unknown, to?: number): void;
}

const states = new Map<string, PageState>();
const outboxes = new WeakMap<Electron.WebContents, StateOutbox>();
/** The states each page has asked for, let go of as its document goes. */
const asked = new WeakMap<StatePage, Set<PageState>>();
const phones = new Listeners<(channel: string, value: unknown) => void>();

/** A state as JSON, but for the field its declaration sets aside: with it a page would draw the same again. */
function saidBy(value: unknown, aside: string | undefined): string {
	return JSON.stringify(
		aside === undefined || !isRecord(value)
			? value
			: { ...value, [aside]: undefined },
	);
}

/** One state of a family's: how it stands, and who listens. */
export class PageState {
	readonly #listeners = new Map<StatePage, Listener>();
	/** What it said when it was read last, the same value for as long as it says the same. */
	#newest: Said | undefined;
	/** Read since it last changed, or being read. */
	#read = false;
	/** A reading that is waited for is under way. */
	#reading = false;
	#due = false;
	#phoneJson: string | undefined;

	/**
	 * `stands`: how it stands, for every page, or a promise of it where it
	 * is read from elsewhere; undefined: each has its own (`listen`).
	 * `failed`: where a reading that throws goes when nobody waits for it.
	 * `aside`: the field two readings may differ in and be the same (`State`).
	 */
	constructor(
		readonly channel: string,
		private readonly stands: (() => unknown) | undefined,
		readonly phones: boolean,
		private readonly failed: (channel: string, error: unknown) => void,
		private readonly aside?: string,
	) {
		states.set(channel, this);
	}

	/** As it stands now. */
	now(): unknown {
		this.#read = false;
		return this.#said()?.value;
	}

	#said(): Said | undefined {
		if (this.#read) return this.#newest;
		// Read again once it ends (`#waitFor`).
		if (this.#reading) return undefined;
		const value = this.stands?.();
		this.#read = true;
		if (!(value instanceof Promise)) return this.#take(value);
		this.#waitFor(value);
		return (this.#newest = undefined);
	}

	#take(value: unknown): Said | undefined {
		if (value === undefined) return (this.#newest = undefined);
		const json = saidBy(value, this.aside);
		if (json !== this.#newest?.json) this.#newest = { value, json };
		return this.#newest;
	}

	/**
	 * Tell what `reading` comes to. One at a time: what changes meanwhile, or
	 * a page that begins to listen, has it read again instead, so what is told
	 * is never older than what was told before it, or than the change.
	 */
	#waitFor(reading: Promise<unknown>): void {
		this.#reading = true;
		const ended = (current: () => void) => {
			this.#reading = false;
			if (this.#read) current();
			this.#tell();
		};
		reading.then(
			(value) => {
				ended(() => this.#take(value));
			},
			(error: unknown) => {
				ended(() => {
					if (!pagesClosed()) this.failed(this.channel, error);
				});
			},
		);
	}

	/**
	 * `page` begins to listen, and is told how it stands at once, or once it
	 * is read: whatever main says of it from now on comes after.
	 */
	listen(page: StatePage, own: (() => unknown) | undefined): void {
		statesOf(page).add(this);
		const listener: Listener = { page, own, json: undefined };
		this.#listeners.set(page, listener);
		this.#read = false;
		const said = this.#news(listener);
		if (said !== undefined) page.send(this.channel, said);
	}

	/** `page` listens no more. */
	letGo(page: StatePage): void {
		this.#listeners.delete(page);
	}

	/** What `listener` has not heard, which it has from here on. */
	#news(listener: Listener): unknown {
		if (this.#listeners.get(listener.page) !== listener) return undefined;
		let said: Said | undefined;
		if (listener.own === undefined) said = this.#said();
		else {
			const value = listener.own();
			if (value !== undefined)
				said = { value, json: saidBy(value, this.aside) };
		}
		if (said === undefined || said.json === listener.json) return undefined;
		listener.json = said.json;
		return said.value;
	}

	/** The same as main's turn ends, where nobody waits for what throws. */
	#newsLater(read: () => unknown): unknown {
		// No page is drawn on once they are closed (`lifecycle.ts`).
		if (pagesClosed()) return undefined;
		try {
			return read();
		} catch (error) {
			this.failed(this.channel, error);
			return undefined;
		}
	}

	/** It moved: for every page, or for `only` one where each has its own. */
	changed(only?: StatePage): void {
		this.#read = false;
		this.#tell(only);
	}

	/** Tell who listens what they have not heard, as main's turn ends. */
	#tell(only?: StatePage): void {
		let direct = this.phones && phones.size > 0;
		for (const listener of this.#listeners.values()) {
			if (only !== undefined && listener.page !== only) continue;
			const outbox = outboxOf(listener.page);
			if (outbox === undefined) direct = true;
			else
				outbox.state(this.channel, () =>
					this.#newsLater(() => this.#news(listener)),
				);
		}
		if (!direct || this.#due) return;
		this.#due = true;
		queueMicrotask(() => {
			this.#due = false;
			for (const listener of [...this.#listeners.values()]) {
				if (outboxOf(listener.page) || listener.page.isDestroyed()) continue;
				const news = this.#newsLater(() => this.#news(listener));
				if (news !== undefined) listener.page.send(this.channel, news);
			}
			if (!this.phones || phones.size === 0) return;
			this.#newsLater(() => {
				const said = this.#said();
				if (said === undefined || said.json === this.#phoneJson) return;
				this.#phoneJson = said.json;
				phones.tell(this.channel, said.value);
			});
		});
	}
}

/** What `page` is told through: a region itself, which its document's holds. */
function outboxOf(page: StatePage): StateOutbox | undefined {
	return "state" in page ? page : outboxes.get(page);
}

/** What `page` listens to, until it is gone or its document starts over. */
function statesOf(page: StatePage): Set<PageState> {
	const has = asked.get(page);
	if (has !== undefined) return has;
	const all = new Set<PageState>();
	asked.set(page, all);
	const gone = () => {
		for (const state of all) state.letGo(page);
		all.clear();
	};
	if ("state" in page) page.once("destroyed", gone);
	else onDocumentGone(page, gone);
	return all;
}

/**
 * The state changed, or may have: every page that listens is told how it
 * stands as this turn of main's ends, unless that is what it heard last.
 * `only`: the one region whose own it is.
 */
export function changed(
	state: State<never> & { readonly channel: string },
	only?: RegionInstance,
): void {
	states.get(state.channel)?.changed(only);
}

/** Whether `channel` is a state's that is answered. */
export function isStateChannel(channel: string): boolean {
	return states.has(channel);
}

/** What `page` is told goes with all else a turn says to it. */
export function sayThrough(
	page: Electron.WebContents,
	outbox: StateOutbox,
): void {
	outboxes.set(page, outbox);
}

/** The states a phone hears, from now on: each as it changed. */
export function onPhoneState(
	listener: (channel: string, value: unknown) => void,
): () => void {
	return phones.add(listener);
}

/**
 * How a state a phone hears stands now, as a page that begins to listen to
 * it is told: for the phone's stream, which is no page and begins to listen
 * to them all as it opens (`web/webServer.ts`). `undefined`: there is
 * nothing to say of it yet.
 */
export function stateNow(channel: string): unknown {
	const state = states.get(channel);
	if (state?.phones !== true)
		throw new InvariantViolation(`nothing answers ${channel}`);
	return state.now();
}
