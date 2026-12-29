/** A whole one of what `main/agent/claudeBilling.ts` declares, for the tests that make them. */

import type { ClaudeRound } from "./claudeBilling.js";

/** A whole `ClaudeRound`: a test names what its case is about. */
export const aClaudeRound = (
	over: Pick<ClaudeRound, "agent" | "machine"> & Partial<ClaudeRound>,
): ClaudeRound => ({
	status: "idle",
	session: undefined,
	stopped: undefined,
	unasked: false,
	...over,
});
