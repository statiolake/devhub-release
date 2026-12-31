/**
 * The order of the Sidebar: which Workspaces and Agents it lists, in which
 * section and in what order. Read by the page that draws the rows, by the model
 * that lands a close and by the chords and the pickers that walk them, so none
 * of them can disagree with another.
 */

import type { AgentSnapshot, AppSnapshot } from "./appModel.js";
import { workspaceHolding } from "./workspaceHolding.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { sameContext, type NavigationContext } from "./navigationContext.js";
import type { Workspace } from "./workspace.js";
import type { Agent } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";

export interface SidedAgent extends Partial<Pick<Agent, "managed">> {
  /** `AgentWire.direct`. */
  readonly direct?: boolean;
}

export interface SidedWorkspace
  extends Pick<Workspace, "id">,
    Partial<Pick<Workspace, "managed" | "pinned">> {
  readonly agents?: readonly SidedAgent[];
}

/** What is drawn as the Orchestrator's row, while it has them. */
export interface OrchestratorsOwn {
  readonly orchestratorWorkspaceId?: WorkspaceId | undefined;
  readonly orchestratorAgentId?: AgentId | undefined;
}

export interface OwnPlaces
  extends Pick<OrchestratorsOwn, "orchestratorWorkspaceId"> {
  readonly scratchWorkspaceId: WorkspaceId;
}

export interface TabbedWorkspace extends Pick<Workspace, "id"> {
  readonly agents: readonly Pick<AgentSnapshot, "id" | "parentId">[];
}

export interface SidebarPlaces<W> extends OwnPlaces {
  readonly workspaces: readonly W[];
}

export interface SidebarSections<W> {
  readonly scratch: W;
  readonly orchestrator: W | undefined;
  /**
   * The Workspaces the orchestrator manages, drawn under its row in their lanes
   * (`orchestratorLanes.ts`), with their managed agents.
   */
  readonly managed: readonly W[];
  /**
   * The person's: the rows below Scratch, and what the digits count. A
   * Workspace the orchestrator opened by itself is not listed, though it exists
   * and works. A managed one with an agent of the person's own in it is one
   * Workspace drawn in both places, each with its own agents.
   */
  readonly rows: readonly W[];
}

/**
 * Scratch is entry 1. A snapshot whose Scratch is not among its Workspaces is a
 * broken snapshot, and it throws.
 */
export function sidebarWorkspaces<W extends SidedWorkspace>(
  snapshot: SidebarPlaces<W>,
): SidebarSections<W> {
  const scratch = snapshot.workspaces.find(
    (workspace) => workspace.id === snapshot.scratchWorkspaceId,
  );
  if (scratch === undefined) {
    throw new Error(
      `Scratch ${snapshot.scratchWorkspaceId} is not one of the snapshot's workspaces`,
    );
  }
  const orchestrator =
    snapshot.orchestratorWorkspaceId === undefined
      ? undefined
      : snapshot.workspaces.find(
          (workspace) =>
            workspace.id === snapshot.orchestratorWorkspaceId &&
            workspace !== scratch,
        );
  const rest = snapshot.workspaces.filter(
    (workspace) => workspace !== scratch && workspace !== orchestrator,
  );
  return {
    scratch,
    orchestrator,
    managed: rest.filter((workspace) => workspace.managed === true),
    rows: rest.filter((workspace) =>
      amongPersonsRows(workspace.pinned === true, holdsOwnAgents(workspace)),
    ),
  };
}

export function amongPersonsRows(pinned: boolean, holdsOwn: boolean): boolean {
  return pinned || holdsOwn;
}

/**
 * Whether the Sidebar draws `agent` under the Orchestrator row, rather than
 * among the person's rows with their treatment (unread marks).
 */
export function orchestratorsAgent(agent: SidedAgent): boolean {
  return agent.managed === true && agent.direct !== true;
}

/**
 * The orchestrator's work is not the person's to read, so it has no unread mark
 * and is in no count.
 */
export function unreadByPerson(
  agent: Pick<Agent, "managed" | "unread">,
  direct: boolean,
): AgentStatus | undefined {
  return orchestratorsAgent({ managed: agent.managed, direct })
    ? undefined
    : agent.unread;
}

/**
 * Whether `agent` is what the Orchestrator row is or draws under it: also the
 * helpers in its Workspace (its forks, its leader turns). What the person is
 * told of them is the escalations they raise, never their turns
 * (`main/shell/agentNotifications.ts`).
 */
export function orchestratorOwns(
  snapshot: Pick<OwnPlaces, "orchestratorWorkspaceId">,
  workspace: { readonly id: WorkspaceId },
  agent: SidedAgent,
): boolean {
  return (
    (snapshot.orchestratorWorkspaceId !== undefined &&
      workspace.id === snapshot.orchestratorWorkspaceId) ||
    orchestratorsAgent(agent)
  );
}

/**
 * Whether an agent of the person's own is in it: then it is among the person's
 * rows, whoever opened it, which is what keeps a Workspace open once its last
 * agent has gone (`model/unheldWorkspaces.ts`).
 */
export function holdsOwnAgents(
  workspace: Pick<SidedWorkspace, "agents">,
): boolean {
  return (workspace.agents ?? []).some((agent) => !orchestratorsAgent(agent));
}

/** Every Workspace in the order main walks the Sidebar. */
export function sidebarOrder<W>(parts: SidebarSections<W>): readonly W[] {
  // A Workspace drawn in both places (`holdsOwnAgents`) is one Workspace,
  // walked once: where it first stands, under the Orchestrator row.
  return [
    ...new Set([
      ...(parts.orchestrator === undefined ? [] : [parts.orchestrator]),
      ...parts.managed,
      parts.scratch,
      ...parts.rows,
    ]),
  ];
}
/**
 * Of a Workspace's Agents, those that stand on their own: a row, a tab and an
 * entry of every list each. One shown in another Agent's conversation
 * (`parent`) is listed there, as a subagent is, and nowhere else.
 */
export function listedAgents<
  A extends { readonly parentId?: string | undefined },
>(agents: readonly A[]): readonly A[] {
  return agents.filter((agent) => agent.parentId === undefined);
}

export type ListedAgents = "orchestrator" | "own";

/**
 * The Agents drawn under one row of their Workspace; `side` undefined: the
 * Workspace has one row. The orchestrator agent is none of them: its row is its
 * own.
 */
export function agentsOfRow<
  A extends SidedAgent & Pick<AgentSnapshot, "id" | "parentId">,
>(
  agents: readonly A[],
  side: ListedAgents | undefined,
  orchestratorAgentId: AgentId | undefined,
): readonly A[] {
  return listedAgents(agents).filter(
    (agent) =>
      agent.id !== orchestratorAgentId &&
      (side === undefined ||
        orchestratorsAgent(agent) === (side === "orchestrator")),
  );
}

/**
 * The Agents drawn in one run with `agentId`, in their order: the ones a move
 * of its row goes over. One drawn elsewhere is no neighbour. The helpers in the
 * Orchestrator's Workspace are one run, whoever manages them.
 */
export function agentLane<
  A extends SidedAgent & Pick<AgentSnapshot, "id" | "parentId">,
>(
  workspace: { readonly id: WorkspaceId; readonly agents: readonly A[] },
  agentId: AgentId,
  places: OrchestratorsOwn,
): readonly AgentId[] {
  const own = workspace.agents.find((agent) => agent.id === agentId);
  if (own === undefined) return [];
  const side =
    workspace.id === places.orchestratorWorkspaceId
      ? undefined
      : orchestratorsAgent(own)
        ? "orchestrator"
        : "own";
  return agentsOfRow(workspace.agents, side, places.orchestratorAgentId).map(
    (agent) => agent.id,
  );
}

/** All the selection can be on, but the Orchestrator's row. */
export type SidebarRow = Exclude<
  NavigationContext,
  { readonly kind: "orchestrator" }
>;

/** Whatever the Sidebar's shape. */
export function workspacesAsListed<W extends SidedWorkspace>(
  places: Parameters<typeof sidebarWorkspaces<W>>[0],
): readonly W[] {
  return sidebarOrder(sidebarWorkspaces(places));
}

/**
 * Every row of the tree, of both kinds, over Workspaces already in the order
 * the Sidebar draws them. An Agent's close lands by it over its own Workspace
 * alone, so it stays in that Workspace.
 */
export function tabOrder(
  workspaces: readonly TabbedWorkspace[],
): readonly SidebarRow[] {
  return workspaces.flatMap((workspace): SidebarRow[] => [
    { kind: "workspace", workspaceId: workspace.id },
    ...listedAgents(workspace.agents).map(
      (agent): SidebarRow => ({ kind: "agent", agentId: agent.id }),
    ),
  ]);
}

/**
 * Nothing when the tab is no row of the list asked: the Orchestrator row's
 * Workspace is drawn as that row, a Workspace that is the orchestrator's alone
 * is no entry of the person's, and one nothing holds is drawn nowhere until it
 * is closed.
 */
export function tabPosition(
  tabs: readonly SidebarRow[],
  tab: SidebarRow,
): number | undefined {
  const at = tabs.findIndex((candidate) => sameContext(candidate, tab));
  return at < 0 ? undefined : at;
}

/**
 * Where the selection lands when the row it was on is gone
 * (`docs/window-and-pages.md`, "A close asks once, then acts"): the one rule
 * for every way a row goes. Nothing when no row of `rows` stands.
 *
 * `rows`: those of what held the one that went, as they stood before
 * (`tabOrder`); `stands`: which of them are still there.
 */
export function landingTab(
  rows: readonly SidebarRow[],
  gone: SidebarRow,
  stands: (tab: SidebarRow) => boolean,
  orchestrators: OrchestratorsOwn = {},
): NavigationContext | undefined {
  // What was selected and is no row of it: the first one that stands.
  const at = tabPosition(rows, gone) ?? -1;
  const row =
    rows.slice(at + 1).find(stands) ??
    rows.slice(0, Math.max(at, 0)).reverse().find(stands);
  if (row === undefined) return undefined;
  return isOrchestratorsTab(row, orchestrators)
    ? { kind: "orchestrator" }
    : row;
}

export function isOrchestratorsTab(
  tab: SidebarRow,
  of: OrchestratorsOwn,
): boolean {
  return tab.kind === "workspace"
    ? tab.workspaceId === of.orchestratorWorkspaceId
    : tab.agentId === of.orchestratorAgentId;
}

/**
 * Where the selection stands when some of what `was` there may have gone: where
 * it was while that is there, and an Agent that went lands by the one rule
 * (`landingTab`) in its Workspace.
 *
 * Nothing when its Workspace went too: which row comes after a Workspace's is
 * the Sidebar's grouping, which is git's answer (`AppSnapshot.workspaceOrder`)
 * and not in what is asked here.
 */
export function landedIn(
  selected: NavigationContext,
  was: readonly TabbedWorkspace[],
  stands: (tab: SidebarRow) => boolean,
  orchestrators?: OrchestratorsOwn,
): NavigationContext | undefined {
  // The row is always there, whatever the mode and with no orchestrator.
  if (selected.kind === "orchestrator" || stands(selected)) return selected;
  if (selected.kind === "workspace") return undefined;
  const owner = workspaceHolding(was, selected.agentId);
  return owner === undefined
    ? undefined
    : landingTab(tabOrder([owner]), selected, stands, orchestrators);
}

/**
 * The Workspace a page or the model stands in. The Orchestrator row's own
 * counts: a command on the Workspace in view acts on it there as from any
 * Workspace's.
 */
export function selectedWorkspace<
  One extends {
    readonly id: string;
    readonly agents: readonly { readonly id: string }[];
  },
>(
  standing: Omit<SidebarPlaces<One>, "scratchWorkspaceId"> &
    Pick<AppSnapshot, "selection">,
  /** Where, when it is not the selection (a page's own place). */
  context: NavigationContext = standing.selection.context,
): One | undefined {
  if (context.kind === "agent")
    return workspaceHolding(standing.workspaces, context.agentId);
  const id =
    context.kind === "workspace"
      ? context.workspaceId
      : standing.orchestratorWorkspaceId;
  return standing.workspaces.find((workspace) => workspace.id === id);
}
