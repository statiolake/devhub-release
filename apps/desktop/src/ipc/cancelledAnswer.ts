/**
 * How main answers a page's call that was cancelled, which is no fault
 * (`docs/window-and-pages.md`): the page's bridge rejects the page's promise
 * with it (`preload/bridge.ts`).
 */

import { asString, isRecord } from "../model/record.js";
export interface CancelledAnswer {
	/** The failure's message (`NamedFailure`). */
	readonly devhubCallCancelled: string;
}

export function cancelledIn(answer: unknown): string | undefined {
	if (!isRecord(answer)) return undefined;
	const said = (answer as Partial<CancelledAnswer>).devhubCallCancelled;
	return asString(said);
}
