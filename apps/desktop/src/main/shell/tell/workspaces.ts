/**
 * The open Workspaces and their Agents as the command line reports them
 * (`devhub --tell workspace list`): in the order the Sidebar draws them.
 */

import type { DirectOf } from "../../../model/drawnOrder.js";
import { drawnAgent } from "../../../model/drawnAgent.js";
import { type TellWorkspace, type TellPorts } from "../../cli/tell/ports.js";
import { orderWorkspaces } from "../../../model/workspaceOrder.js";
import type { RepositoryStatusWatcher } from "../repositoryStatus.js";
import type { AppModel } from "../../../model/appModel.js";

export interface TellWorkspacesPorts {
	readonly model: () => AppModel;
	readonly repositoryStatus: () => RepositoryStatusWatcher;
}

export function tellWorkspaces(
	ports: TellWorkspacesPorts,
): () => readonly TellWorkspace[] {
	return () => {
		const model = ports.model();
		const status = ports.repositoryStatus();
		return orderWorkspaces(
			model.rows.map((workspace) => ({
				id: workspace.id,
				key: workspace.key,
				label: model.workspaceLabel(workspace.id),
				workspace,
			})),
			(one) => status.repositoryOf(one.id),
			model.workspaceOrder,
		)
			.filter(({ workspace }) => workspace.opened)
			.map(({ id, label, workspace }) => ({
				id,
				name: label,
				root: workspace.root,
				machine: workspace.machine,
				scratch: id === model.scratchWorkspaceId,
				orchestrator: id === model.orchestratorWorkspaceId,
				managed: workspace.managed,
				selected: id === model.selectedWorkspaceId(),
				repository: status.of(id),
				repositoryAge: status.ageOf(id),
				agents: workspace.agents,
			}));
	};
}

/** How an Agent's row in the Sidebar draws it (`agentWire`), for a command line. */
export function tellDrawn(ports: {
	readonly model: () => AppModel;
	readonly directOf: DirectOf;
}): TellPorts["drawn"] {
	return (agent) =>
		drawnAgent(
			agent,
			ports.model().childrenOf(agent.id),
			ports.directOf(agent.id),
		);
}
