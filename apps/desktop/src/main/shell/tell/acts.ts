/**
 * What a command line does to an open Agent or Workspace: the intents a click
 * in the window sends, with what a sheet would ask answered beforehand and
 * nothing drawn. The orchestrator's side and DevHub itself stop, restart and
 * close by the same.
 */

import { goTo } from "../../../model/intents.js";
import type { NavigationContext } from "../../../model/navigationContext.js";
import { type AgentId, type WorkspaceId } from "../../../model/ids.js";
import { openWorkspace } from "../openNamed.js";
import type { RepositoryStatusWatcher } from "../repositoryStatus.js";
import {
	answeredCloses,
	type AnsweredCloses,
	type AnsweredClosesPorts,
} from "../answeredCloses.js";

export interface TellActsPorts extends AnsweredClosesPorts {
	readonly repositoryStatus: () => Pick<
		RepositoryStatusWatcher,
		"of" | "looked" | "checkoutLooked"
	>;
	readonly bringToFront: () => void;
}

export interface TellActs extends AnsweredCloses {
	renameAgent(agentId: AgentId, name: string): Promise<void>;
	resetAgentName(agentId: AgentId): Promise<void>;
	manageAgent(agentId: AgentId): Promise<void>;
	manageWorkspace(workspaceId: WorkspaceId): Promise<void>;
	readonly lookAtWorkspace: RepositoryStatusWatcher["looked"];
	setAgentMeta(
		agentId: AgentId,
		key: string,
		value: string | undefined,
	): Promise<void>;
	focusWorkspace(workspaceId: WorkspaceId): Promise<void>;
	focusAgent(agentId: AgentId): Promise<void>;
	focusOrchestrator(): Promise<void>;
}

export function tellActs(ports: TellActsPorts): TellActs {
	const { model, dispatch } = ports;
	const focus = async (context: NavigationContext): Promise<void> => {
		await dispatch(goTo(context));
		ports.bringToFront();
	};
	return {
		...answeredCloses(ports),
		renameAgent: async (agentId, name) => {
			await dispatch({
				kind: "rename_agent",
				agentId: agentId,
				name: name,
			});
		},
		resetAgentName: async (agentId) => {
			await dispatch({
				kind: "reset_agent_name",
				agentId: agentId,
			});
		},
		manageAgent: async (agentId) => {
			await dispatch({
				kind: "set_agent_managed",
				agentId: agentId,
				managed: true,
			});
		},
		manageWorkspace: async (workspaceId) => {
			await dispatch({
				kind: "set_workspace_managed",
				workspaceId: openWorkspace(model(), workspaceId).id,
				managed: true,
			});
		},
		lookAtWorkspace: (workspaceId) =>
			ports.repositoryStatus().looked(workspaceId),
		setAgentMeta: async (agentId, key, value) => {
			await dispatch({
				kind: "set_agent_meta",
				agentId: agentId,
				key,
				...(value === undefined ? {} : { value }),
			});
		},
		focusWorkspace: (workspaceId) =>
			focus({ kind: "workspace", workspaceId: workspaceId }),
		focusAgent: (agentId) => focus({ kind: "agent", agentId: agentId }),
		focusOrchestrator: () => focus({ kind: "orchestrator" }),
	};
}
