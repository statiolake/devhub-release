/** A page that listens to a state of main's, for the tests of what moves one. */

import type { State } from "../ipc/calls.js";
import { PageState, sayThrough } from "./pageStates.js";
import { fakeOf } from "../model/fake.testKit.js";

/**
 * A page that begins to listen to `state` now, `stands` being main's answer
 * of it. The answer: what it was told, in order, how it stood first; asked
 * for, main's turn has ended.
 */
export function heardOf<T>(
	state: State<T> & { readonly channel: string },
	stands: () => T | undefined,
): () => readonly T[] {
	const told: T[] = [];
	let due: (() => unknown) | undefined;
	const page = {
		send: (_channel: string, value: T) => told.push(value),
		on: () => page,
		once: () => page,
	};
	const contents = fakeOf<Electron.WebContents>("WebContents", page);
	sayThrough(contents, {
		state: (_channel, read) => {
			due = read;
		},
	});
	new PageState(
		state.channel,
		stands,
		false,
		(_channel, error) => {
			throw error;
		},
		state.aside,
	).listen(contents, undefined);
	return () => {
		const news = due?.();
		due = undefined;
		if (news !== undefined) told.push(news as T);
		return told;
	};
}
