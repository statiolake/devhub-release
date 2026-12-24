/**
 * What a row's commands are offered on: a Workspace's and an Agent's. The one
 * rule its menu (`shell/components/sidebar/rowMenu.ts`), the key, the command
 * line and the menu bar (`main/shell/chords.ts`) ask, so a command is offered
 * alike wherever it is chosen. `restart_agent` is not here: its rule is
 * `agentRestart`, by which the menu leaves it out and the key is answered with
 * why not.
 */

import { isFollowedKind, type AgentPresentation } from "./agentProfile.js";
import type { Agent } from "./agent.js";
import { turnReadable } from "./turns.js";

/** What putting something under the Orchestrator's management is called on a menu. */
export const HAND_OVER_LABEL = "Orchestrator で管理";

/** The rows that are DevHub's own. */
export interface OwnPlaces {
  readonly scratchWorkspaceId: string;
  readonly orchestratorWorkspaceId?: string | undefined;
}

/**
 * Whether the Workspace is one the person or the Orchestrator opened: Scratch
 * (today's folder) and the Orchestrator's own are DevHub's, and are neither
 * closed, moved, managed nor given a container.
 */
export function ordinaryWorkspace(id: string, places: OwnPlaces): boolean {
  return (
    id !== places.scratchWorkspaceId && id !== places.orchestratorWorkspaceId
  );
}

export type WorkspaceRowCommand =
  | "close_workspace"
  | "toggle_workspace_managed"
  | "attach_container"
  | "reopen_in_container"
  | "detach_container"
  | "open_container_terminal";

export function workspaceOffers(
  command: WorkspaceRowCommand,
  workspace: {
    readonly id: string;
    readonly managed?: boolean | undefined;
    readonly container?: unknown;
  },
  places: OwnPlaces,
): boolean {
  if (!ordinaryWorkspace(workspace.id, places)) return false;
  switch (command) {
    case "close_workspace":
    case "attach_container":
    case "reopen_in_container":
      return true;
    case "toggle_workspace_managed":
      // Nothing takes one out again.
      return workspace.managed !== true;
    case "detach_container":
    case "open_container_terminal":
      return workspace.container !== undefined;
  }
}

/** Why the Agent is never the Orchestrator's to manage; undefined: it can be. */
export function agentUnmanageable(
  agent: { readonly id: string; readonly presentation: AgentPresentation },
  orchestratorAgentId: string | undefined,
): "orchestrator" | "terminal" | undefined {
  if (agent.id === orchestratorAgentId) return "orchestrator";
  return turnReadable(agent) ? undefined : "terminal";
}

export function agentOffers(
  command: "toggle_workspace_managed" | "open_cli_in_terminal",
  agent: {
    readonly id: string;
    readonly presentation: AgentPresentation;
    readonly managed?: boolean | undefined;
    readonly profile: Pick<Agent["profile"], "kind">;
  },
  orchestratorAgentId: string | undefined,
): boolean {
  switch (command) {
    case "toggle_workspace_managed":
      return (
        agent.managed !== true &&
        agentUnmanageable(agent, orchestratorAgentId) === undefined
      );
    case "open_cli_in_terminal":
      // A CLI whose sessions DevHub can name.
      return isFollowedKind(agent.profile.kind);
  }
}
