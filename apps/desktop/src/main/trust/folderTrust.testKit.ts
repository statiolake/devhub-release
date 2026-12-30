import { anAgentId } from "../../model/ids.testKit.js";
import type { AskTrust, TrustOutcome, TrustStart } from "./folderTrust.js";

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

/** The Agent that asks, where which it is does not matter. */
export const ASKER = {
	kind: "agent",
	agentId: anAgentId("agent-1"),
	name: "Reviewer",
} as const;

/** A start that can go without a server, and cannot keep out of a folder. */
export const aTrustStart = (over: Partial<TrustStart> = {}): TrustStart => ({
	cli: "claude",
	partial: true,
	keepsOut: () => Promise.resolve(false),
	env: {},
	...over,
});

export const trustsAll: AskTrust = (request) =>
	Promise.resolve({
		kind: "answered",
		answers: request.items.map(() => ({ trusted: true })),
	});
