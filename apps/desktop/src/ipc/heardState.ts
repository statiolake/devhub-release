/**
 * What a page has heard of a state (`ipc/calls.ts`): the newest of it, and
 * who of the page listens. A desktop's page hears it from main
 * (`preload/bridge.ts`), a phone's on its stream (`web/link.ts`).
 *
 * One that begins to listen once the page has heard of it is told the
 * newest. It is told it as the first is, after it has begun: never while it
 * is still being given the way to stop.
 */

import { Listeners } from "../model/listeners.js";
export class HeardState<T> {
	readonly #listeners = new Listeners<(value: T) => void>();
	#newest: { readonly value: T } | undefined;

	listen(listener: (value: T) => void): () => void {
		const off = this.#listeners.add(listener);
		let listening = true;
		if (this.#newest !== undefined)
			queueMicrotask(() => {
				if (this.#newest !== undefined && listening)
					listener(this.#newest.value);
			});
		return () => {
			listening = false;
			off();
		};
	}

	/** The page is told it: as it stands, or as it has become. */
	told(value: T): void {
		this.#newest = { value };
		this.#listeners.tell(value);
	}
}
