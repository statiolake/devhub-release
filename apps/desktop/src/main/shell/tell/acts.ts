/**
 * What a command line does to an open Agent or Workspace (`devhub --tell`):
 * the intents a click in the window sends, with what a sheet would ask
 * answered beforehand and nothing drawn. The orchestrator's side and DevHub
 * itself stop, restart and close by the same.
 */

import type { NavigationContext } from "../../../model/navigationContext.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../../model/ids.js";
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
	/** DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
}

export interface TellActs extends AnsweredCloses {
	renameAgent(agentId: string, name: string): Promise<void>;
	/** Back to the label DevHub gives it (`reset_agent_name`). */
	resetAgentName(agentId: string): Promise<void>;
	/**
	 * Put an agent under the orchestrator's management; its workspace is too
	 * (`AppModel.setAgentManaged`).
	 */
	manageAgent(agentId: string): Promise<void>;
	/** Put a workspace under the orchestrator's management (`AppModel.setWorkspaceManaged`). */
	manageWorkspace(workspaceId: string): Promise<void>;
	/** What is old of the Workspace's branch, Issue and pull request, read again. */
	lookAtWorkspace(workspaceId: string): Promise<void>;
	/** Set (or, with undefined, remove) one of an agent's own pairs. */
	setAgentMeta(
		agentId: string,
		key: string,
		value: string | undefined,
	): Promise<void>;
	focusWorkspace(workspaceId: string): Promise<void>;
	focusAgent(agentId: string): Promise<void>;
	/** The Orchestrator row, and DevHub in front. */
	focusOrchestrator(): Promise<void>;
}

export function tellActs(ports: TellActsPorts): TellActs {
	const { model, dispatch } = ports;
	/**
	 * The command line going somewhere on purpose: the place enters Back and
	 * Forward's history at once (`NavigationReason`).
	 */
	const focus = async (context: NavigationContext): Promise<void> => {
		await dispatch({ type: "select_context", context, reason: "explicit" });
		ports.bringToFront();
	};
	return {
		...answeredCloses(ports),
		// The rename sheet's intent, and the model's own way back to its label.
		renameAgent: async (agentId, name) => {
			await dispatch({
				type: "rename_agent",
				agentId: parseAgentId(agentId),
				name: name,
			});
		},
		resetAgentName: async (agentId) => {
			await dispatch({
				type: "reset_agent_name",
				agentId: parseAgentId(agentId),
			});
		},
		manageAgent: async (agentId) => {
			await dispatch({
				type: "set_agent_managed",
				agentId: parseAgentId(agentId),
				managed: true,
			});
		},
		manageWorkspace: async (workspaceId) => {
			await dispatch({
				type: "set_workspace_managed",
				workspaceId: openWorkspace(model(), workspaceId).id,
				managed: true,
			});
		},
		lookAtWorkspace: (workspaceId) =>
			ports.repositoryStatus().looked(workspaceId),
		// One of an Agent's own pairs, set; removed without a value.
		setAgentMeta: async (agentId, key, value) => {
			await dispatch({
				type: "set_agent_meta",
				agentId: parseAgentId(agentId),
				key,
				...(value === undefined ? {} : { value }),
			});
		},
		focusWorkspace: (workspaceId) =>
			focus({ kind: "workspace", workspaceId: parseWorkspaceId(workspaceId) }),
		focusAgent: (agentId) =>
			focus({ kind: "agent", agentId: parseAgentId(agentId) }),
		focusOrchestrator: () => focus({ kind: "orchestrator" }),
	};
}
