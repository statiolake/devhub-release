/**
 * What a phone's call has to ask first, told to that phone
 * (`docs/web-ui.md`, "Sheets"): a close, a restart or a reviewed message
 * asked for from a phone puts its question on the phone's own page, not on
 * the window, where nobody may be. A question put up while a phone's call is
 * carried out (`Modals.openModal`) goes with the call's answer.
 *
 * One that comes up after the call was answered is the window's: nobody
 * waits for it on the phone any more.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
	isPhoneAsk,
	type ModalRequest,
	type PhoneAsk,
} from "../../ipc/modals.js";

/** The questions of one call; `undefined` once it is answered. */
interface Asking {
	asks: PhoneAsk[] | undefined;
}

const calls = new AsyncLocalStorage<Asking>();

/** Carry out a phone's call: what it is answered, and what is to be asked with it. */
export async function withPhoneAsks<T>(
	work: () => Promise<T>,
): Promise<{ readonly value: T; readonly asks: readonly PhoneAsk[] }> {
	const asks: PhoneAsk[] = [];
	const asking: Asking = { asks };
	try {
		return { value: await calls.run(asking, work), asks };
	} finally {
		asking.asks = undefined;
	}
}

/** Puts `request` to the phone whose call is being carried out; false: there is none, or it is not a phone's to answer. */
export function askPhone(request: ModalRequest): boolean {
	const asks = calls.getStore()?.asks;
	if (asks === undefined || !isPhoneAsk(request)) return false;
	asks.push(request);
	return true;
}
