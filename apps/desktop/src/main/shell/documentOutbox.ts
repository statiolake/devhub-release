/**
 * What main tells the window's document, one action at a time.
 *
 * One thing the person does (a Workspace chosen, a tab switched) moves several
 * of the facts main says to the document: the projection, the arrangement, the
 * window's title. Said as separate messages, each arrives in a task of its own,
 * and a frame drawn between two of them shows the new projection in the old
 * arrangement. So everything said in one turn of main's work is held and sent
 * as one message (`DOCUMENT_BATCH_CHANNEL`) at its end, the first microtask
 * after it: before the answer to the request that caused it, which goes out
 * when its handler's promise settles.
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

type Held =
	| {
			readonly kind: "message";
			readonly channel: string;
			readonly args: unknown[];
	  }
	| {
			readonly kind: "state";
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

	#live(): Electron.WebContents | undefined {
		const contents = this.contents();
		return contents?.isDestroyed() === true ? undefined : contents;
	}

	isDestroyed(): boolean {
		return this.#live() === undefined;
	}

	send(channel: string, ...args: unknown[]): void {
		if (this.isDestroyed()) return;
		this.#hold({ kind: "message", channel, args });
	}

	tell<T>({ channel }: Pushed<T>, value: NoInfer<T>): void {
		this.send(channel, value);
	}

	/**
	 * Said in the place in the turn it first changed.
	 */
	state(channel: string, read: () => unknown, to?: number): void {
		if (this.isDestroyed()) return;
		if (
			this.#held.some(
				(one) =>
					one.kind === "state" && one.channel === channel && one.to === to,
			)
		)
			return;
		this.#hold({ kind: "state", channel, read, to });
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

	flush(): void {
		this.#due = false;
		const held: [string, unknown[]][] = [];
		for (const one of this.#held.splice(0)) {
			if (one.kind === "message") {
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
