/**
 * What is said to a running Agent from outside its conversation: the configured
 * actions (`[agent_actions]`), and what is done about a failure of it.
 */

import type { ConfiguredAgentAction } from "../model/configTables/agentActions.js";
import {
	type AgentFailureRemedy,
	isAgentFailureRemedy,
} from "../model/agentFailureNotice.js";
import type { AppOutcomeWire } from "./appShell.js";
import { call, family, state } from "./calls.js";
import { agent, by, named, takes } from "./takes.js";
import type { AgentId } from "../model/ids.js";

export interface AgentActionWire
	extends Pick<ConfiguredAgentAction, "id" | "trigger" | "button"> {
	readonly displayName: string;
}

export const AGENT_ACTION_CALLS = family("agentActions", {
	/** The actions that exist, in the order Settings lists them. */
	onAgentActions: state<readonly AgentActionWire[]>({ phone: "hears" }),
	/**
	 * Say one of them to a running Agent: queued, as the Issue flow's first
	 * message is.
	 */
	runAgentAction: call<(agentId: AgentId, actionId: string) => AppOutcomeWire>({
		heard: takes(["agentId", agent], ["actionId", named]),
		phone: "acts",
	}),
	/** Rejects with the remedy's own failure. */
	answerAgentFailure: call<
		(agentId: AgentId, remedy: AgentFailureRemedy) => void
	>({
		heard: takes(
			["agentId", agent],
			["remedy", by(isAgentFailureRemedy, "a remedy of an Agent's failure")],
		),
		phone: "acts",
	}),
});
