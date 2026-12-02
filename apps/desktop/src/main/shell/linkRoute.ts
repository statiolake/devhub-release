/**
 * Where a web page clicked in DevHub opens (`AppController.openLink`,
 * `docs/browser.md`): which Workspace's browser, and what the view selects
 * so that browser is on screen. Pure, over the model's answers, so the
 * routing is tested without a window.
 */

import type { LinkTarget } from "../../ipc/contract.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	type AgentId,
	type WorkspaceId,
	workspaceId as parseWorkspaceId,
} from "../../model/domain.js";

/** The model's answers a link's route is read from. */
export type LinkRouteModel = Pick<
	AppModel,
	| "agent"
	| "linkWorkspaceId"
	| "orchestratorAgentId"
	| "pairedAgentIn"
	| "sideWorkspaceId"
	| "terminalAgentId"
	| "workspace"
>;

/**
 * Open in `workspaceId`'s browser after selecting `select` (nothing: that
 * Workspace's right area is the one on screen already) — or, with no
 * Workspace to show it in, in the system's handler.
 */
export type LinkRoute =
	| {
			readonly kind: "browser";
			readonly workspaceId: WorkspaceId;
			readonly select?:
				| { readonly kind: "agent"; readonly agentId: AgentId }
				| { readonly kind: "workspace"; readonly workspaceId: WorkspaceId };
	  }
	| { readonly kind: "external" };

/**
 * A link's route. With a `target` (a link about a task: its Workspace) it
 * opens in that Workspace's browser, beside the target's Agent when that is
 * open there, else beside the Workspace's own (`pairedAgentIn`), else with
 * the Workspace itself selected — never another Workspace's, never the
 * system's. With none, or once the target's Workspace has closed: the right
 * area's it was clicked in (`sideWorkspace`), else the selected or last
 * selected Workspace's (`linkWorkspaceId`), beside the Agent shown when it
 * is that Workspace's, else its own; with no Agent there (or only the
 * orchestrator, which has no right area), the system's handler.
 */
export function routeLink(
	model: LinkRouteModel,
	target: LinkTarget | undefined,
	sideWorkspace: string | undefined,
): LinkRoute {
	const targeted =
		target === undefined ? undefined : parseWorkspaceId(target.workspaceId);
	if (targeted !== undefined && model.workspace(targeted) !== undefined) {
		if (model.sideWorkspaceId() === targeted)
			return { kind: "browser", workspaceId: targeted };
		const own =
			target?.agentId === undefined ? undefined : parseAgentId(target.agentId);
		const beside =
			own !== undefined && model.agent(own)?.workspaceId === targeted
				? own
				: model.pairedAgentIn(targeted);
		return {
			kind: "browser",
			workspaceId: targeted,
			select:
				beside === undefined || beside === model.orchestratorAgentId
					? { kind: "workspace", workspaceId: targeted }
					: { kind: "agent", agentId: beside },
		};
	}
	const workspaceId =
		sideWorkspace !== undefined
			? parseWorkspaceId(sideWorkspace)
			: model.linkWorkspaceId();
	if (workspaceId === undefined) return { kind: "external" };
	const shown = model.terminalAgentId();
	const beside =
		shown !== undefined && model.agent(shown)?.workspaceId === workspaceId
			? shown
			: model.pairedAgentIn(workspaceId);
	// The orchestrator is shown on its own row, with no right area.
	if (beside === undefined || beside === model.orchestratorAgentId)
		return { kind: "external" };
	return beside === shown
		? { kind: "browser", workspaceId }
		: {
				kind: "browser",
				workspaceId,
				select: { kind: "agent", agentId: beside },
			};
}

/** What a page sent as `openLink`'s target, checked: `LinkTarget`'s shape. */
export function isLinkTarget(value: unknown): value is LinkTarget {
	if (typeof value !== "object" || value === null) return false;
	const { workspaceId, agentId, ...rest } = value as Record<string, unknown>;
	return (
		typeof workspaceId === "string" &&
		(agentId === undefined || typeof agentId === "string") &&
		Object.keys(rest).length === 0
	);
}
