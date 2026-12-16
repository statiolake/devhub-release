/**
 * What main tells the window's document, one action at a time.
 *
 * One thing the person does (a Workspace chosen, a tab switched) moves
 * several of the facts main says to the document: the projection, the
 * arrangement, where the keyboard goes, a page host's chrome, the window's
 * title. Said as separate messages, each arrives in a task of its own, and
 * a frame drawn between two of them shows the new projection in the old
 * arrangement. So everything said in one turn of main's work is held and
 * sent as one message (`CHANNELS.documentBatch`) at its end, the first
 * microtask after it: before the answer to the request that caused it,
 * which goes out when its handler's promise settles. The document's
 * preload hands each part to its channel's listeners in order, in one task
 * (`preload/shell.ts`), so the document applies the action's consequences
 * in one frame.
 */

import { CHANNELS } from "../../ipc/contract.js";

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
	| { readonly channel: string; readonly read: () => unknown[] | undefined };

export class DocumentOutbox implements DocumentTarget {
	readonly #held: Held[] = [];
	#due = false;

	constructor(
		private readonly contents: () => Electron.WebContents | undefined,
	) {}

	isDestroyed(): boolean {
		const contents = this.contents();
		return contents === undefined || contents.isDestroyed();
	}

	/** Said with whatever else this turn says, at its end. */
	send(channel: string, ...args: unknown[]): void {
		if (this.isDestroyed()) return;
		this.#hold({ channel, args });
	}

	/**
	 * A state the document holds only the newest of (the arrangement, where
	 * the keyboard goes): said once a turn however often it moved in it,
	 * `read` as the turn ends — nothing when it says nothing new
	 * (`undefined`) — in the place it was first stated.
	 */
	state(channel: string, read: () => unknown[] | undefined): void {
		if (this.isDestroyed()) return;
		if (this.#held.some((one) => "read" in one && one.channel === channel))
			return;
		this.#hold({ channel, read });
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
		const contents = this.contents();
		if (contents === undefined || contents.isDestroyed()) return;
		contents.postMessage(channel, message, transfer);
	}

	/** Send what is held, as one message. */
	flush(): void {
		this.#due = false;
		const held: [string, unknown[]][] = [];
		for (const one of this.#held.splice(0)) {
			const args = "read" in one ? one.read() : one.args;
			if (args !== undefined) held.push([one.channel, args]);
		}
		const contents = this.contents();
		if (held.length === 0 || contents === undefined || contents.isDestroyed())
			return;
		if (held.length === 1) {
			const [channel, args] = held[0]!;
			contents.send(channel, ...args);
			return;
		}
		contents.send(CHANNELS.documentBatch, held);
	}
}
