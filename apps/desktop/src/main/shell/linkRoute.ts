/**
 * Which Workspace's browser a web page clicked in DevHub opens in
 * (`docs/browser.md`, "Links in DevHub open here"). Pure, over the model's and
 * the repository poll's answers, so the routing is tested without a window.
 */

import { isOfRepository } from "../../model/workspaceRepository.js";
import type { WorkspaceRepository } from "../../model/workspaceRepository.js";
import type { LinkTarget } from "../../ipc/links.js";
import type { AppModel } from "../../model/appModel.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import {
	branchNamesIssue,
	issueFromBranch,
	parseGitHubItemUrl,
	parseGitHubRepositoryOfPage,
	type IssueReference,
	itemId,
} from "../../model/github.js";
export type LinkRouteModel = Pick<
	AppModel,
	"agent" | "orchestratorAgentId" | "workspace" | "scratchWorkspaceId"
>;

/**
 * The one answer to which Workspace a link belongs to. Never the selected or
 * last selected one: what was on screen says nothing about what a link is.
 */
export function linkWorkspace(
	model: LinkRouteModel,
	repositories: readonly WorkspaceRepository[],
	url: string,
	origin: LinkTarget,
): WorkspaceId {
	const open = (id: WorkspaceId | undefined): WorkspaceId | undefined =>
		id === undefined || model.workspace(id) === undefined ? undefined : id;
	const agentId = origin.agentId;
	const agentWorkspace = (id: AgentId | undefined) =>
		id === undefined ? undefined : open(model.agent(id)?.workspaceId);
	const orchestrator =
		agentId !== undefined && agentId === model.orchestratorAgentId;
	return (
		open(origin.workspaceId) ??
		open(origin.page) ??
		(orchestrator ? undefined : agentWorkspace(agentId)) ??
		checkoutOf(url, repositories, open) ??
		(orchestrator ? agentWorkspace(agentId) : undefined) ??
		model.scratchWorkspaceId
	);
}

/** The one open checkout a GitHub page is of; several are none of them. */
function checkoutOf(
	url: string,
	repositories: readonly WorkspaceRepository[],
	open: (id: WorkspaceId) => WorkspaceId | undefined,
): WorkspaceId | undefined {
	const only = (
		matches: (entry: WorkspaceRepository) => boolean,
	): WorkspaceId | undefined => {
		const found = repositories.flatMap((entry) => {
			const id = open(entry.workspaceId);
			return id !== undefined && matches(entry) ? [id] : [];
		});
		return found.length === 1 ? found[0] : undefined;
	};
	const item = parseGitHubItemUrl(url);
	if (item !== undefined) {
		const isIt = (one: IssueReference | undefined) =>
			one !== undefined && itemId(one) === itemId(item);
		const named = only(
			(entry) =>
				isIt(entry.pullRequest) ||
				isIt(entry.issue) ||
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
	return only((entry) => isOfRepository(entry, repository));
}
