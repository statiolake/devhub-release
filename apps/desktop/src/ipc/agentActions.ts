/**
 * What is said to a running Agent from outside its conversation: the
 * configured actions (`[agent_actions]`), and what is done about a failure
 * of it. Its page asks, on the desktop and on the phone.
 */

import type { AgentActionTrigger } from "../model/agentActions.js";
import {
	type AgentFailureRemedy,
	isAgentFailureRemedy,
} from "../model/agentFailureNotice.js";
import type { AppOutcomeWire } from "./appShell.js";
import { call, family, state } from "./calls.js";
import { agent, by, named, takes } from "./takes.js";
import type { AgentId } from "../model/ids.js";

/** One thing DevHub can say to an agent, and what makes it say it. */
export interface AgentActionWire {
	readonly id: string;
	readonly displayName: string;
	/**
	 * What fires it. The Issue flow offers every `issue` action as a choice;
	 * every other trigger is a Smart Button's, drawn on an Agent's pane while
	 * its condition holds (`smartButtonTriggers` in `model/agentActions.ts`).
	 */
	readonly trigger: AgentActionTrigger;
	/**
	 * Whether it is drawn as a Smart Button when its trigger holds. Always false
	 * for an Issue action. The Agent actions sheet lists it either way.
	 */
	readonly button: boolean;
}

export const AGENT_ACTION_CALLS = family("agentActions", {
	/**
	 * The actions that exist, in the order Settings lists them: a row of
	 * buttons stands for as long as its pane does, and its wording may be
	 * edited in Settings meanwhile.
	 */
	onAgentActions: state<readonly AgentActionWire[]>({ phone: "hears" }),
	/**
	 * Say one of them to a running Agent. Queued rather than sent, on the same
	 * terms as the Issue flow's first message: the injection waits for a
	 * settled idle screen, so a shortcut pressed while the Agent is working
	 * lands when it is next listening. A refusal says why.
	 */
	runAgentAction: call<
		(agentId: string, actionId: string) => AppOutcomeWire,
		[agentId: AgentId, actionId: string]
	>({
		heard: takes(["agentId", agent], ["actionId", named]),
		phone: "acts",
	}),
	/**
	 * A remedy pressed on an Agent's failure notice, in its page
	 * (`model/agentFailureNotice.ts`): carried out in main while the failure
	 * still offers it. Its own failure rejects.
	 */
	answerAgentFailure: call<
		(agentId: string, remedy: AgentFailureRemedy) => void
	>({
		heard: takes(
			["agentId", agent],
			["remedy", by(isAgentFailureRemedy, "a remedy of an Agent's failure")],
		),
		phone: "acts",
	}),
});
