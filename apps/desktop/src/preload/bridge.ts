/**
 * The parts a page's bridge is assembled from.
 *
 * One function per fragment in `ipc/contract.ts`, so that "the projection"
 * means the same calls on every page that has it rather than calls each page
 * spells for itself. Nothing here decides anything: each member
 * forwards one request and lets the failure through. A rejected call surfaces
 * in the page's error area rather than being turned into a quiet default here.
 *
 * What a window's bridge *is* is decided in `preload/<window>.ts` (the main
 * window's `shell.ts`, Settings', the Task Manager's, the Token Manager's),
 * which names the fragments it takes and spells the members only it has.
 * That file is the enforcement: a member a window does not own is absent
 * from the object the context bridge exposes, so its page cannot spell it.
 *
 * Every DevHub renderer is sandboxed, and a sandboxed preload is a single
 * CommonJS file with no module resolver behind it. Each window's preload is
 * bundled on its own, which is why this module is shared as source and never
 * as a chunk.
 */

import { CLIPBOARD_CALLS } from "../ipc/clipboard.js";
import { PAGE_CALLS, WINDOW_KEY_CALLS } from "../ipc/page.js";
import { Listeners } from "../model/listeners.js";
import { ipcRenderer } from "electron";
import type { Bridge, Family, RegionKind } from "../ipc/calls.js";
import { cancelledIn } from "../ipc/cancelledAnswer.js";
import { HeardState } from "../ipc/heardState.js";
import { SAID_CALLS } from "../ipc/said.js";

/** The document's port to a host process main started, and which start of it. */
export interface HostPort {
	readonly port: MessagePort;
	readonly generation: number;
}

/** Who in this document listens to each channel main pushes on. */
const heard = new Map<string, Listeners<(...said: unknown[]) => void>>();

/**
 * Who listens to a channel main pushes on. The document has one listener on
 * the channel however many of its parts listen (every pane's page reads
 * the snapshot and the appearance): they are told in the order they began.
 */
function onChannel(channel: string): Listeners<(...said: unknown[]) => void> {
	const listeners = heard.get(channel);
	if (listeners !== undefined) return listeners;
	const all = new Listeners<(...said: unknown[]) => void>();
	heard.set(channel, all);
	ipcRenderer.on(channel, (_event, ...said: unknown[]) => {
		all.tell(...said);
	});
	return all;
}

export function on<T>(
	channel: string,
	listener: (payload: T) => void,
): () => void {
	return onChannel(channel).add((payload) => {
		listener(payload as T);
	});
}

/**
 * A state (`ipc/calls.ts`), as its page listens to it: `listen` to what main
 * says of it, then `ask` for it as it stands, which main says the same way.
 *
 * The document asks once, however many of its parts listen (`HeardState`).
 */
function heardState(
	listen: (heard: (value: unknown) => void) => void,
	ask: () => void,
): (listener: (value: unknown) => void) => () => void {
	const state = new HeardState<unknown>();
	let asked = false;
	return (listener) => {
		const stop = state.listen(listener);
		if (!asked) {
			asked = true;
			listen((value) => {
				state.told(value);
			});
			ask();
		}
		return stop;
	};
}

/**
 * A push main makes to one instance of a region (`Asker`): its instance
 * first, then what it carries.
 */
function onFor<T>(
	instance: number,
	channel: string,
	listener: (payload: T) => void,
): () => void {
	return onChannel(channel).add((to, payload) => {
		if (to === instance) listener(payload as T);
	});
}

/** Who waits for main to have been heard, in the order they asked. */
const askedSaid: (() => void)[] = [];

/** Settles once the page has heard all that main has said by now (`SAID_CALLS`). */
function mainHeard(): Promise<void> {
	const { askSaid, onSaid } = SAID_CALLS;
	if (!heard.has(onSaid.channel))
		on(onSaid.channel, () => {
			askedSaid.shift()?.();
		});
	return new Promise((said) => {
		askedSaid.push(said);
		ipcRenderer.send(askSaid.channel);
	});
}

/** A region's family is made for one instance of it. */
type For<F> = F[keyof F] extends { readonly asker: RegionKind }
	? [instance: number]
	: [];

/** A family (`ipc/calls.ts`), as the page that has it spells it. */
export function familyBridge<F extends Family>(
	family: F,
	...[instance]: For<F>
): Bridge<F> {
	const from = instance === undefined ? [] : [instance];
	const listen = (channel: string) => (listener: (value: unknown) => void) =>
		instance === undefined
			? on(channel, listener)
			: onFor(instance, channel, listener);
	const spelled = {
		call:
			(channel: string, afterSaid: boolean) =>
			async (...given: unknown[]) => {
				const answer: unknown = await ipcRenderer.invoke(
					channel,
					...from,
					...given,
				);
				const cancelled = cancelledIn(answer);
				if (cancelled !== undefined) throw new Error(cancelled);
				if (afterSaid) await mainHeard();
				return answer;
			},
		send:
			(channel: string) =>
			(...given: unknown[]) => {
				ipcRenderer.send(channel, ...from, ...given);
			},
		push: listen,
		state: (channel: string) =>
			heardState(listen(channel), () => {
				ipcRenderer.send(channel, ...from);
			}),
	} as const;
	return Object.fromEntries(
		Object.entries(family).map(([name, member]) => [
			name,
			spelled[member.kind](
				member.channel,
				member.kind === "call" && member.afterSaid === true,
			),
		]),
	) as unknown as Bridge<F>;
}

/**
 * What every window that is not the main one has of `window.devhub`: the
 * failure contract, whether its window has the keys, and the copy of a
 * failure's words (「詳細をコピー」).
 */
export const windowPageBridge = () => ({
	...familyBridge(PAGE_CALLS),
	...familyBridge(WINDOW_KEY_CALLS),
	writeClipboard: familyBridge(CLIPBOARD_CALLS).writeClipboard,
});
