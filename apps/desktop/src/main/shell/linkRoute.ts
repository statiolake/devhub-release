/**
 * Where a web page clicked in DevHub opens (`AppController.openLink`,
 * `docs/browser.md`): which Workspace's browser, and what the view selects
 * so that browser is on screen (`routePage`). Pure, over the model's and the
 * repository poll's answers, so the routing is tested without a window.
 */

import type {
	LinkTarget,
	WorkspaceRepositoryWire,
} from "../../ipc/contract.js";
import type { AppModel } from "../../model/appModel.js";
import {
	type AgentId,
	agentId as parseAgentId,
	type WorkspaceId,
	workspaceId as parseWorkspaceId,
} from "../../model/domain.js";
import {
	branchNamesIssue,
	issueFromBranch,
	linkNamesItem,
	parseGitHubItemUrl,
	parseGitHubRepositoryOfPage,
	sameRepositoryName,
} from "../../model/github.js";
import {
	type PageRouteModel,
	type PageSelect,
	routePage,
} from "./pageRoute.js";

/** The model's answers a link's route is read from. */
export type LinkRouteModel = PageRouteModel &
	Pick<AppModel, "workspace" | "scratchWorkspaceId">;

/**
 * Where a link came from, as far as anybody knows: what the page that
 * opened it said (`target`: the Workspace it is about, the Agent it came
 * from), and the Workspace whose page (its right area's, its terminal) it
 * was clicked in (`page`).
 */
export interface LinkOrigin {
	readonly target?: LinkTarget;
	readonly page?: string;
}

/**
 * Open in `workspaceId`'s browser after selecting `select` (nothing: that
 * Workspace's pages are the ones on screen already).
 */
export interface LinkRoute {
	readonly workspaceId: WorkspaceId;
	readonly select?: PageSelect;
}

/**
 * A link's route: its Workspace (`linkWorkspace`), shown by `routePage`'s
 * one rule — beside the Agent it came from when that Agent is open there.
 */
export function routeLink(
	model: LinkRouteModel,
	repositories: readonly WorkspaceRepositoryWire[],
	url: string,
	origin: LinkOrigin,
): LinkRoute {
	const workspaceId = linkWorkspace(model, repositories, url, origin);
	const asker =
		origin.target?.agentId === undefined
			? undefined
			: parseAgentId(origin.target.agentId);
	const select = routePage(model, workspaceId, asker);
	return select === undefined ? { workspaceId } : { workspaceId, select };
}

/**
 * The one answer to which Workspace a link belongs to, first that is open:
 *
 * 1. the Workspace it is about (`target.workspaceId`: a task's, a row's);
 * 2. the Workspace whose page it was clicked in (`page`);
 * 3. the Workspace of the Agent it came from (`target.agentId`) — but the
 *    Orchestrator's, whose links are about the tasks it runs, comes after 4
 *    and 5;
 * 4. for a GitHub Issue or pull request, the one Workspace whose checkout
 *    is it: the branch names it (`branchNamesIssue`, `owner/repo#N` too), or
 *    it is the Issue or pull request the poll read for the branch;
 * 5. for any page of a GitHub repository, the one Workspace that is a
 *    checkout of that repository (several — worktrees — are none of them);
 * 6. Scratch.
 *
 * Never the selected or last selected Workspace: what was on screen says
 * nothing about what a link is.
 */
export function linkWorkspace(
	model: LinkRouteModel,
	repositories: readonly WorkspaceRepositoryWire[],
	url: string,
	origin: LinkOrigin,
): WorkspaceId {
	const open = (id: string | undefined): WorkspaceId | undefined => {
		if (id === undefined) return undefined;
		const parsed = parseWorkspaceId(id);
		return model.workspace(parsed) === undefined ? undefined : parsed;
	};
	const agent =
		origin.target?.agentId === undefined
			? undefined
			: parseAgentId(origin.target.agentId);
	const agentWorkspace = (id: AgentId | undefined) =>
		id === undefined ? undefined : open(model.agent(id)?.workspaceId);
	const orchestrator =
		agent !== undefined && agent === model.orchestratorAgentId;
	return (
		open(origin.target?.workspaceId) ??
		open(origin.page) ??
		(orchestrator ? undefined : agentWorkspace(agent)) ??
		checkoutOf(url, repositories, open) ??
		(orchestrator ? agentWorkspace(agent) : undefined) ??
		model.scratchWorkspaceId
	);
}

/** Steps 4 and 5 of `linkWorkspace`: the one open checkout a GitHub page is of. */
function checkoutOf(
	url: string,
	repositories: readonly WorkspaceRepositoryWire[],
	open: (id: string) => WorkspaceId | undefined,
): WorkspaceId | undefined {
	const only = (
		matches: (entry: WorkspaceRepositoryWire) => boolean,
	): WorkspaceId | undefined => {
		const found = repositories.flatMap((entry) => {
			const id = open(entry.workspaceId);
			return id !== undefined && matches(entry) ? [id] : [];
		});
		return found.length === 1 ? found[0] : undefined;
	};
	const item = parseGitHubItemUrl(url);
	if (item !== undefined) {
		const named = only(
			(entry) =>
				linkNamesItem(entry.pullRequest?.url, item) ||
				linkNamesItem(entry.issue?.url, item) ||
				(entry.branch !== undefined &&
					(entry.issueRepository === undefined
						? issueFromBranch(entry.branch)?.in !== undefined &&
							branchNamesIssue(entry.branch, item, item)
						: branchNamesIssue(entry.branch, item, entry.issueRepository))),
		);
		if (named !== undefined) return named;
	}
	const repository = parseGitHubRepositoryOfPage(url);
	if (repository === undefined) return undefined;
	return only(
		(entry) =>
			entry.issueRepository !== undefined &&
			sameRepositoryName(entry.issueRepository, repository),
	);
}

/**
 * What a page sent as `openLink`'s target, checked: `LinkTarget`'s shape —
 * a Workspace, an Agent, or both.
 */
export function isLinkTarget(value: unknown): value is LinkTarget {
	if (typeof value !== "object" || value === null) return false;
	const { workspaceId, agentId, ...rest } = value as Record<string, unknown>;
	return (
		(workspaceId === undefined || typeof workspaceId === "string") &&
		(agentId === undefined || typeof agentId === "string") &&
		(workspaceId !== undefined || agentId !== undefined) &&
		Object.keys(rest).length === 0
	);
}
