/**
 * Where a task is: its Agents held against the Workspaces open now. Which
 * Workspace an Agent of it is in, where its links open, which folders its
 * file paths are looked for in, and in what order its Agents are shown.
 */

import { isOfRepository } from "../model/workspaceRepository.js";
import { onThisMac } from "../model/location.js";
import { workspaceHolding } from "../model/workspaceHolding.js";
import type { WorkspaceRepositories } from "../model/workspaceRepository.js";
import type { LinkTarget } from "./links.js";
import type { TaskAgentWire, TaskWire } from "./orchestratorBoard.js";
import { memberAgent } from "./boardReading.js";
import { type RepositoryReference } from "../model/github.js";
import { isThisMachine } from "../model/machineId.js";
import type { Sent } from "../model/sent.js";
import type { WorkspaceId, AgentId } from "../model/ids.js";
import type { AgentSnapshot, WorkspaceSnapshot } from "../model/appModel.js";

/** An open Workspace, as far as a task's Agents are looked for in it. */
export interface OpenWorkspace extends Pick<WorkspaceSnapshot, "id"> {
	readonly agents: readonly Pick<AgentSnapshot, "id">[];
}

/**
 * The open Workspace a task's Agent is in: the one listing it, else the
 * one it was bound in (`TaskAgentWire.workspaceId`) while that is open.
 */
export function workspaceOfTaskAgent(
	agent: Pick<TaskAgentWire, "agentId" | "workspaceId">,
	workspaces: readonly OpenWorkspace[],
): WorkspaceId | undefined {
	return (
		workspaceHolding(workspaces, agent.agentId)?.id ??
		workspaces.find((one) => one.id === agent.workspaceId)?.id
	);
}

/**
 * The Workspace a task is worked in: that of its first Agent (oldest bound
 * first) whose Workspace is open.
 */
export function workspaceOfTask(
	agents: readonly Pick<TaskAgentWire, "agentId" | "workspaceId">[],
	workspaces: readonly OpenWorkspace[],
): WorkspaceId | undefined {
	for (const agent of agents) {
		const found = workspaceOfTaskAgent(agent, workspaces);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * The folders on this Mac a task's file paths are looked for in: each bound
 * Agent's own and its Workspace's, the latest Agent first, then
 * `orchestratorFolder` when none of them is in a Workspace on this Mac. Main
 * takes an escalation's pictures from the first of these Workspaces
 * (`EscalationFolders`), so what it raised with is found again here.
 */
export function taskFolders(
	task: Pick<TaskWire, "agents">,
	workspaces: readonly (OpenWorkspace &
		Sent<WorkspaceSnapshot, { root: true; location: { kind: true } }>)[],
	orchestratorFolder: string | undefined,
): readonly string[] {
	const folders: string[] = [];
	const add = (folder: string | undefined) => {
		if (folder !== undefined && folder !== "" && !folders.includes(folder))
			folders.push(folder);
	};
	let inWorkspace = false;
	for (const agent of [...task.agents].reverse()) {
		if (agent.machine === undefined || isThisMachine(agent.machine))
			add(agent.folder);
		const workspace = workspaceHolding(workspaces, agent.agentId);
		if (workspace === undefined || !onThisMac(workspace)) continue;
		inWorkspace = true;
		add(workspace.root);
	}
	if (!inWorkspace) add(orchestratorFolder);
	return folders;
}

/**
 * Where a link in a task's page opens (`PagesShown.openLink`): the
 * task's Workspace, whether or not an Agent of it is open — that of
 * `prefer` (the question's own Agent), else of the one `%N` names
 * (`memberAgentId`), else of the latest open, else of the latest bound —
 * stopped ones too, at the open Workspace main names at a stopped one's
 * folder; with no Agent in one, the one open Workspace of the
 * repository its Issues and pull requests are in. The Agent goes with it
 * when it is open there, to be shown beside. Nothing: the task has no
 * Workspace (or several of its repository), and its links open as any
 * link outside a task does.
 */
export function taskLinkTarget(
	task: TaskWire,
	workspaces: readonly OpenWorkspace[],
	repositories: WorkspaceRepositories,
	prefer?: AgentId,
): LinkTarget | undefined {
	const latest = [...task.agents].reverse();
	const order = [
		task.agents.find((one) => one.agentId === prefer),
		memberAgent(task),
		...latest.filter((one) => one.live),
		...latest,
	];
	for (const agent of order) {
		if (agent === undefined) continue;
		const workspaceId = workspaceOfTaskAgent(agent, workspaces);
		if (workspaceId !== undefined)
			return agent.live
				? { workspaceId, agentId: agent.agentId }
				: { workspaceId };
	}
	const repository = taskRepository(task);
	if (repository === undefined) return undefined;
	const open = new Set<WorkspaceId>(workspaces.map((one) => one.id));
	const matches = repositories.workspaces.filter(
		(one) => open.has(one.workspaceId) && isOfRepository(one, repository),
	);
	// Several (worktrees of it): no one of them is the task's.
	return matches.length === 1
		? { workspaceId: matches[0]!.workspaceId }
		: undefined;
}

/** The repository a task's work is in: its first pull request's, else its Issue's. */
export function taskRepository(
	task: Pick<TaskWire, "pulls" | "issue">,
): RepositoryReference | undefined {
	return task.pulls?.[0] ?? task.issue;
}

/**
 * A task's agents in the order its page and its popover show them, all of
 * them: the contact (the open question's agent, which the answer is for)
 * first, then the open ones, then the stopped, each group in the task's own
 * order (the sim's F9b: a stopped duplicate listed before the member at work).
 */
export function shownAgents<
	T extends { readonly agentId: AgentId; readonly live: boolean },
>(agents: readonly T[], contact: AgentId | undefined): readonly T[] {
	const rank = (one: T) => (one.agentId === contact ? 0 : one.live ? 1 : 2);
	return [...agents].sort((a, b) => rank(a) - rank(b));
}
