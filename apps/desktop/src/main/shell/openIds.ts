import type { AppModel } from "../../model/appModel.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";

export function openAgentIds(model: AppModel): ReadonlySet<AgentId> {
	return new Set(model.agents.map((agent) => agent.id));
}

export function openWorkspaceIds(model: AppModel): ReadonlySet<WorkspaceId> {
	return new Set(model.workspaces.map((one) => one.id));
}
