/**
 * What a phone's call has to ask first, told to that phone (`docs/web-ui.md`,
 * "Sheets"): on the window nobody may be there to answer.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import {
	isPhoneAsk,
	type ModalRequest,
	type PhoneAsk,
} from "../../ipc/modals.js";

/**
 * `undefined` once the call is answered: a question that comes up after that is
 * the window's, as nobody waits for it on the phone any more.
 */
interface Asking {
	asks: PhoneAsk[] | undefined;
}

const calls = new AsyncLocalStorage<Asking>();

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

/**
 * False: no phone's call is being carried out, or the question is not a phone's
 * to answer.
 */
export function askPhone(request: ModalRequest): boolean {
	const asks = calls.getStore()?.asks;
	if (asks === undefined || !isPhoneAsk(request)) return false;
	asks.push(request);
	return true;
}
