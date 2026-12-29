/**
 * Whose a CLI session's tokens are, among DevHub's own Agents: an Agent that
 * is open, or, for a session no Agent was seen running, what is written down
 * of it (a task's binding, its Agent's metadata).
 */

import type { Agent } from "../../model/agent.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import type { MachineId } from "../../model/machineId.js";
import { machineRanOn } from "../../model/taskAgents.js";
import { ownerRole, type SessionOwner } from "../../model/tokenReport.js";
import { isTokenCli } from "../../model/tokenTranscripts.js";
import type { Workspace } from "../../model/workspace.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import type { TokenReportContext } from "./tokenUsageService.js";

/** `agent` of `workspace`, open now. */
export function openOwner(
	model: Pick<AppModel, "workspaceLabel">,
	workspace: Workspace,
	agent: Agent,
	orchestrator: AgentId | undefined,
): SessionOwner {
	return {
		agentId: agent.id,
		name: agent.name,
		profile: agent.profile.displayName,
		machine: workspace.machine,
		workspaceId: workspace.id,
		workspaceLabel: model.workspaceLabel(workspace.id),
		role: ownerRole(agent, orchestrator),
	};
}

export interface Recorded {
	readonly tasks: TokenReportContext["tasks"];
	readonly recordOf: SessionMetaFile["of"];
	readonly orchestrator: AgentId | undefined;
}

/** Whose `session` was, by what is written down; undefined: nothing says. */
export function recordedOwner(
	{ tasks, recordOf, orchestrator }: Recorded,
	machine: MachineId,
	cli: string,
	session: SessionId,
): SessionOwner | undefined {
	const bound = tasks
		.flatMap(({ agents }) => agents)
		.find(
			(entry) =>
				entry.sessions.includes(session) && machineRanOn(entry) === machine,
		);
	// An Agent a task is bound to is under the orchestrator's management.
	if (bound !== undefined)
		return {
			agentId: bound.agentId,
			name: bound.name,
			machine,
			role: ownerRole({ id: bound.agentId, managed: true }, orchestrator),
		};
	if (!isTokenCli(cli)) return undefined;
	const record = recordOf(cli, session);
	if (record?.name === undefined) return undefined;
	return {
		name: record.name,
		machine,
		role: ownerRole({ managed: record.managed === true }, orchestrator),
	};
}
