/**
 * Where a web page clicked in DevHub opens (`AppController.openLink`,
 * `docs/browser.md`): which Workspace's browser, and what the view selects
 * so that browser is on screen (`routePage`). Pure, over the model's answers, so the
 * routing is tested without a window.
 */

import type { LinkTarget } from "../../ipc/contract.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	type WorkspaceId,
	workspaceId as parseWorkspaceId,
} from "../../model/domain.js";
import {
	type PageRouteModel,
	type PageSelect,
	routePage,
} from "./pageRoute.js";

/** The model's answers a link's route is read from. */
export type LinkRouteModel = PageRouteModel &
	Pick<AppModel, "linkWorkspaceId" | "workspace">;

/**
 * Open in `workspaceId`'s browser after selecting `select` (nothing: that
 * Workspace's pages are the ones on screen already) — or, with no
 * Workspace to show it in, in the system's handler.
 */
export type LinkRoute =
	| {
			readonly kind: "browser";
			readonly workspaceId: WorkspaceId;
			readonly select?: PageSelect;
	  }
	| { readonly kind: "external" };

/**
 * A link's route. With a `target` (a link about a task: its Workspace) it
 * opens in that Workspace's browser — never another Workspace's, never the
 * system's — beside the target's Agent when that is open there. With none,
 * or once the target's Workspace has closed: the right area's it was
 * clicked in (`sideWorkspace`), else the selected or last selected
 * Workspace's (`linkWorkspaceId`); with no Workspace at all, the system's
 * handler. Where the browser is shown is `routePage`'s one rule: where the
 * Workspace's pages are on screen, else beside its Agent, else in its own
 * view.
 */
export function routeLink(
	model: LinkRouteModel,
	target: LinkTarget | undefined,
	sideWorkspace: string | undefined,
): LinkRoute {
	const targeted =
		target === undefined ? undefined : parseWorkspaceId(target.workspaceId);
	const open =
		targeted !== undefined && model.workspace(targeted) !== undefined
			? targeted
			: undefined;
	const workspaceId =
		open ??
		(sideWorkspace !== undefined
			? parseWorkspaceId(sideWorkspace)
			: model.linkWorkspaceId());
	if (workspaceId === undefined) return { kind: "external" };
	const asker =
		open === undefined || target?.agentId === undefined
			? undefined
			: parseAgentId(target.agentId);
	const select = routePage(model, workspaceId, asker);
	return select === undefined
		? { kind: "browser", workspaceId }
		: { kind: "browser", workspaceId, select };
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
