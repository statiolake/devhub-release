/** A whole one of what `main/trust/folderTrust.ts` declares, for the tests that make them. */

import type { TrustOutcome } from "./folderTrust.js";

/** A whole `TrustOutcome`: a test names what its case is about. */
export const aTrustOutcome = (
	over: Partial<TrustOutcome> = {},
): TrustOutcome => ({
	servers: [],
	leftOut: [],
	programsOff: [],
	keepOut: [],
	projectRoot: "/w/a",
	...over,
});
