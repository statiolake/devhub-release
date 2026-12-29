/**
 * What a session launched now is for, as its `DEVHUB_CONTEXT`
 * (`orchestrator/sessionContext.ts`): the router; an agent being made, what
 * its creator said; a running fork's, from its delivery; else a member, from
 * the open task it is bound to (a relaunch). Else none.
 */

import { CONTEXT_VARIABLE } from "./agentEnvironment.js";
import type { AppModel } from "../../model/appModel.js";
import { type AgentId } from "../../model/ids.js";
import {
	formatContext,
	memberContext,
} from "../orchestrator/sessionContext.js";
import type { AskedAgents } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OrchestratorForks } from "./orchestratorForks.js";
import type { OrchestratorHome } from "./orchestratorHome.js";

export interface LaunchContextParts {
	readonly model: () => AppModel;
	readonly home: Pick<OrchestratorHome, "isOrchestratorAgent">;
	readonly forks: Pick<OrchestratorForks, "isFork">;
	/** What an Agent being made was asked for. */
	readonly asked: Pick<AskedAgents, "contextOf">;
	readonly services: Pick<LateServices, "orchestrator" | "tasks">;
}

export function launchContext(
	parts: LaunchContextParts,
	agentId: AgentId,
): string | undefined {
	const { model, home, forks, services } = parts;
	if (home.isOrchestratorAgent(agentId))
		return formatContext({ role: "router" });
	const asked =
		model().agent(agentId)?.launch === undefined
			? undefined
			: parts.asked.contextOf(agentId);
	if (forks.isFork(agentId)) {
		const context =
			services.orchestrator.leaderTurns.forkContext(agentId) ?? asked;
		// Every delivery's start says what its fork is for.
		if (context === undefined)
			console.warn(
				`[devhub] orchestrator fork ${agentId} launches with no ${CONTEXT_VARIABLE}: its delivery said none`,
			);
		return context === undefined ? undefined : formatContext(context);
	}
	if (asked !== undefined) return formatContext(asked);
	const task = services.tasks.taskOfAgent(agentId, model().agents);
	return task === undefined ? undefined : formatContext(memberContext(task));
}
