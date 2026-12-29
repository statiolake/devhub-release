/** A whole one of what `main/agent/claudeBilling.ts` declares, for the tests that make them. */

import type { AgentLastTurn } from "../../model/agentReading.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { ClaudeRound } from "./claudeBilling.js";

/** What a test says of a round. */
export interface ClaudeRoundSaid
	extends Pick<ClaudeRound, "agent" | "machine">,
		Partial<Pick<ClaudeRound["facts"], "sessionId" | "unasked">> {
	readonly status?: AgentStatus;
	/** What its last turn stopped at. */
	readonly stopped?: AgentLastTurn["stopped"];
}

/** A whole `ClaudeRound`: a test names what its case is about. */
export const aClaudeRound = ({
	agent,
	machine,
	status = "idle",
	stopped,
	sessionId,
	unasked = false,
}: ClaudeRoundSaid): ClaudeRound => ({
	agent,
	machine,
	facts: {
		sessionId,
		unasked,
		observation: {
			status,
			failure: undefined,
			activity: undefined,
			...(stopped === undefined
				? {}
				: { lastTurn: { outcome: "failed", stopped } }),
		},
	},
});
