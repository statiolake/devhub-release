/**
 * What a session launched now is for, as its `DEVHUB_CONTEXT`
 * (`orchestrator/sessionContext.ts`). A member's is read off the open task it
 * is bound to when nobody said one (a relaunch).
 */

import { CONTEXT_VARIABLE } from "./agentEnvironment.js";
import type { AppModel } from "../../model/appModel.js";
import { type AgentId } from "../../model/ids.js";
import {
	formatContext,
	memberContext,
	type SessionContext,
} from "../orchestrator/sessionContext.js";
import type { AskedAgents } from "./askedAgent.js";
import type { LateServices } from "./lateServices.js";
import type { OrchestratorForks } from "./orchestratorForks.js";
import type { OrchestratorHome } from "./orchestratorHome.js";

export interface LaunchContextParts {
	readonly model: () => AppModel;
	readonly home: Pick<OrchestratorHome, "isOrchestratorAgent">;
	readonly forks: Pick<OrchestratorForks, "isFork">;
	readonly asked: Pick<AskedAgents, "contextOf">;
	readonly services: Pick<LateServices, "orchestrator" | "tasks">;
}

export function launchContext(
	parts: LaunchContextParts,
	agentId: AgentId,
): string | undefined {
	const { model, home, forks, services } = parts;
	const said = (context: SessionContext) =>
		formatContext(context, services.orchestrator.marks);
	if (home.isOrchestratorAgent(agentId)) return said({ role: "router" });
	const asked =
		model().agent(agentId)?.launch === undefined
			? undefined
			: parts.asked.contextOf(agentId);
	if (forks.isFork(agentId)) {
		const context =
			services.orchestrator.leaderTurns.forkContext(agentId) ?? asked;
		if (context === undefined)
			console.warn(
				`[devhub] orchestrator fork ${agentId} launches with no ${CONTEXT_VARIABLE}: its delivery said none`,
			);
		return context === undefined ? undefined : said(context);
	}
	if (asked !== undefined) return said(asked);
	const task = services.tasks.taskOfAgent(agentId, model().agents);
	return task === undefined ? undefined : said(memberContext(task));
}
