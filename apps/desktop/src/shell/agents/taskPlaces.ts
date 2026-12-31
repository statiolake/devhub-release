import type { AgentId } from "../../model/ids";
import { createContext, useContext } from "react";
import type { AppSnapshotWire, WorkspaceWire } from "../../ipc/appShell";
import type { LinkTarget } from "../../ipc/links";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import { onThisMac } from "../../model/location";
import {
  shownAgents,
  taskFolders,
  taskLinkTarget,
  taskRepository,
  workspaceOfTaskAgent,
} from "../../ipc/taskPlaces";
import { useAgentsPart } from "./AgentsContext";
import type { ThreadPlaces } from "./orchestratorRichText";

/**
 * What a task's texts are read against, `orchestratorFolder` being the
 * Orchestrator's own.
 */
export function taskPlaces(
  task: TaskWire,
  workspaces: AppSnapshotWire["workspaces"],
  orchestratorFolder: string | undefined,
): ThreadPlaces {
  const repository = taskRepository(task);
  return {
    bases: taskFolders(task, workspaces, orchestratorFolder),
    workspaces: workspaces
      .filter(onThisMac)
      .map((one) => ({ id: one.id, root: one.root })),
    ...(repository === undefined ? {} : { repository }),
  };
}

/**
 * One object per target, so a `memo`ed thread (`RichText`) is not drawn again
 * for the same target from a new board.
 */
const linkTargets = new Map<string, LinkTarget>();

function sameTarget(target: LinkTarget | undefined): LinkTarget | undefined {
  if (target === undefined) return undefined;
  const key = `${target.workspaceId ?? ""}\0${target.agentId ?? ""}`;
  const kept = linkTargets.get(key);
  if (kept !== undefined) return kept;
  linkTargets.set(key, target);
  return target;
}

/** The open ones, which a task's links are routed by (`taskLinkTarget`). */
export const LinkWorkspaces = createContext<
  AppSnapshotWire["workspaces"] | undefined
>(undefined);

/** A task's `taskLinkTarget`, for the Agent preferred. */
export function useTaskLinks(
  task: TaskWire,
): (prefer?: AgentId) => LinkTarget | undefined {
  const workspaces = useContext(LinkWorkspaces);
  if (workspaces === undefined)
    throw new Error("a task's links are drawn outside the board's pages");
  const repositories = useAgentsPart("repositoryStatus");
  return (prefer) =>
    sameTarget(taskLinkTarget(task, workspaces, repositories, prefer));
}

export interface TaskWorkspace extends Pick<WorkspaceWire, "id" | "label"> {
  /** The agent it is drawn beside: the first shown that is in it. */
  readonly beside?: AgentId;
}

/**
 * The open Workspaces a task is worked in: the one its links open in first,
 * then every other bound agent's, as they are shown (for a stopped one, the
 * Workspace open at its folder).
 */
export function useTaskWorkspaces(
  task: TaskWire,
  contactId: AgentId | undefined,
): readonly TaskWorkspace[] {
  const open = useContext(LinkWorkspaces) ?? [];
  const first = useTaskLinks(task)(contactId)?.workspaceId;
  const agents = shownAgents(task.agents, contactId).map((agent) => ({
    beside: agent.agentId,
    id: workspaceOfTaskAgent(agent, open),
  }));
  return [...new Set([first, ...agents.map((one) => one.id)])].flatMap((id) => {
    const workspace = open.find((one) => one.id === id);
    if (workspace === undefined) return [];
    const beside = agents.find((one) => one.id === id)?.beside;
    return [
      {
        id: workspace.id,
        label: workspace.label,
        ...(beside === undefined ? {} : { beside }),
      },
    ];
  });
}
