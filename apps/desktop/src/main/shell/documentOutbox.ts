/**
 * What main tells the window's document, one action at a time.
 *
 * One thing the person does (a Workspace chosen, a tab switched) moves
 * several of the facts main says to the document: the projection, the
 * arrangement, where the keyboard goes, a page host's chrome, the window's
 * title. Said as separate messages, each arrives in a task of its own, and
 * a frame drawn between two of them shows the new projection in the old
 * arrangement. So everything said in one turn of main's work is held and
 * sent as one message (`DOCUMENT_BATCH_CHANNEL`) at its end, the first
 * microtask after it: before the answer to the request that caused it,
 * which goes out when its handler's promise settles. The answer may still
 * arrive first; a call whose page goes on from what was said waits for it
 * (`Call.afterSaid`, `ipc/calls.ts`). The document's
 * preload hands each part to its channel's listeners in order, in one task
 * (`preload/shell.ts`), so the document applies the action's consequences
 * in one frame.
 */

import type { Pushed } from "../../ipc/calls.js";
import { DOCUMENT_BATCH_CHANNEL } from "../../ipc/window.js";
import type { StateOutbox } from "../pageStates.js";

/** The document as its senders use it: a web contents' few members. */
export interface DocumentTarget {
	send(channel: string, ...args: unknown[]): void;
	isDestroyed(): boolean;
	postMessage(
		channel: string,
		message: unknown,
		transfer?: Electron.MessagePortMain[],
	): void;
}

/**
 * One part of a turn's message: said as given, or — a state the document
 * holds the newest of — read as the turn ends (`state`).
 */
type Held =
	| { readonly channel: string; readonly args: unknown[] }
	| {
			readonly channel: string;
			readonly read: () => unknown;
			/** The region it is said to, by its instance; absent: the document. */
			readonly to: number | undefined;
	  };

export class DocumentOutbox implements DocumentTarget, StateOutbox {
	readonly #held: Held[] = [];
	#due = false;

	constructor(
		private readonly contents: () => Electron.WebContents | undefined,
	) {}

	/** The document's, while it is there. */
	#live(): Electron.WebContents | undefined {
		const contents = this.contents();
		return contents?.isDestroyed() === true ? undefined : contents;
	}

	isDestroyed(): boolean {
		return this.#live() === undefined;
	}

	/** Said with whatever else this turn says, at its end. */
	send(channel: string, ...args: unknown[]): void {
		if (this.isDestroyed()) return;
		this.#hold({ channel, args });
	}

	/** Something a family says (`ipc/calls.ts`), with whatever else this turn says. */
	tell<T>({ channel }: Pushed<T>, value: NoInfer<T>): void {
		this.send(channel, value);
	}

	/**
	 * A state (`pageStates.ts`), of which the document holds only the newest:
	 * said once a turn however often it moved in it, `read` as the turn ends —
	 * nothing when it says nothing new (`undefined`) — in the place it first
	 * changed. A region's is said as every push to it is: its instance first.
	 */
	state(channel: string, read: () => unknown, to?: number): void {
		if (this.isDestroyed()) return;
		if (
			this.#held.some(
				(one) => "read" in one && one.channel === channel && one.to === to,
			)
		)
			return;
		this.#hold({ channel, read, to });
	}

	#hold(one: Held): void {
		this.#held.push(one);
		if (this.#due) return;
		this.#due = true;
		queueMicrotask(() => {
			this.flush();
		});
	}

	/** A port goes on its own message, after what was said before it. */
	postMessage(
		channel: string,
		message: unknown,
		transfer?: Electron.MessagePortMain[],
	): void {
		this.flush();
		this.#live()?.postMessage(channel, message, transfer);
	}

	/** Send what is held, as one message. */
	flush(): void {
		this.#due = false;
		const held: [string, unknown[]][] = [];
		for (const one of this.#held.splice(0)) {
			if (!("read" in one)) {
				held.push([one.channel, one.args]);
				continue;
			}
			const now = one.read();
			if (now !== undefined)
				held.push([one.channel, one.to === undefined ? [now] : [one.to, now]]);
		}
		const contents = this.#live();
		if (held.length === 0 || contents === undefined) return;
		if (held.length === 1) {
			const [channel, args] = held[0]!;
			contents.send(channel, ...args);
			return;
		}
		contents.send(DOCUMENT_BATCH_CHANNEL, held);
	}
}
