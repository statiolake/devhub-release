/**
 * How main answers a page's call that was cancelled. Electron logs every
 * call main rejects as an error in its handler, and a cancelled one is no
 * fault: main answers it with this (`main/pageIpc.ts`), and the page's
 * bridge rejects the page's promise with it (`preload/bridge.ts`), as it
 * does with any failure.
 */

import { isRecord } from "../model/record.js";
export interface CancelledAnswer {
	/** The failure's message: its wire, serialised (`NamedFailure`). */
	readonly devhubCallCancelled: string;
}

/** The message of a cancelled call's failure, where `answer` is one. */
export function cancelledIn(answer: unknown): string | undefined {
	if (!isRecord(answer)) return undefined;
	const said = (answer as Partial<CancelledAnswer>).devhubCallCancelled;
	return typeof said === "string" ? said : undefined;
}
