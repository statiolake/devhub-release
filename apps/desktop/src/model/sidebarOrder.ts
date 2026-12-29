/**
 * The order of the Sidebar: which Workspaces and Agents it lists, in which
 * section and in what order. The one statement of it, read by the page that
 * draws the rows, by the model that lands a close and by the chords and the
 * pickers that walk them.
 */

import type { AgentSnapshot, AppSnapshot } from "./appModel.js";
import { workspaceHolding } from "./workspaceHolding.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { sameContext, type NavigationContext } from "./navigationContext.js";
import type { Workspace } from "./workspace.js";
import type { Agent } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";

/** What the Sidebar's two sides ask of an Agent (`orchestratorsAgent`). */
export interface SidedAgent extends Partial<Pick<Agent, "managed">> {
  /** The person is in direct talk with it (`AgentWire.direct`). */
  readonly direct?: boolean;
}

/** What they ask of a Workspace: whose it is, and whose Agents are in it. */
export interface SidedWorkspace
  extends Pick<Workspace, "id">,
    Partial<Pick<Workspace, "managed" | "pinned">> {
  readonly agents?: readonly SidedAgent[];
}

/** What is drawn as the Orchestrator's row: its Workspace and its Agent, while it has them. */
export interface OrchestratorsOwn {
  readonly orchestratorWorkspaceId?: WorkspaceId | undefined;
  readonly orchestratorAgentId?: AgentId | undefined;
}

/** The Workspaces of the rows that are DevHub's own: Scratch, and the Orchestrator's while it has one. */
export interface OwnPlaces
  extends Pick<OrchestratorsOwn, "orchestratorWorkspaceId"> {
  readonly scratchWorkspaceId: WorkspaceId;
}

/** A Workspace as the tab order reads it (`tabOrder`): its Agents, each with its parent. */
export interface TabbedWorkspace extends Pick<Workspace, "id"> {
  readonly agents: readonly Pick<AgentSnapshot, "id" | "parent">[];
}

/** What the Sidebar's order is worked out from. */
export interface SidebarPlaces<W> extends OwnPlaces {
  readonly workspaces: readonly W[];
}

/** The Sidebar's sections, each in the order it is drawn in. */
export interface SidebarSections<W> {
  readonly scratch: W;
  /** The Orchestrator row's Workspace, drawn as that row, above Scratch. */
  readonly orchestrator: W | undefined;
  /**
   * The Workspaces the orchestrator manages (`managed`), in the
   * order they arrive in: drawn under the Orchestrator row, in their lanes
   * (`orchestratorLanes.ts`), with their managed agents.
   */
  readonly managed: readonly W[];
  /**
   * The person's: the rows below Scratch, and what the digits count. Only
   * a Workspace the person opened (`pinned`: prefix `f` or `i`, or
   * `devhub --tell` from their side) is one; one
   * the orchestrator opened by itself is not listed, though it exists and
   * works. A Workspace holding an agent of the person's own is among them
   * too, with those agents (`holdsOwnAgents`); a managed one is then one
   * Workspace drawn in both places, each with its own agents.
   */
  readonly rows: readonly W[];
}

/**
 * The Workspaces in the order the Sidebar lists them: Scratch first, as entry
 * 1, then every other Workspace in the snapshot's order.
 *
 * The one statement of "Scratch is entry 1", shared by the page that draws
 * the rows and the chord layer that counts them, so a digit and the row it
 * names cannot come to disagree. A snapshot whose Scratch is not among its
 * Workspaces is a broken snapshot, and it throws.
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

/** Whether a Workspace is among the person's rows: they opened it, or an Agent of theirs is in it (`holdsOwnAgents`). */
export function amongPersonsRows(pinned: boolean, holdsOwn: boolean): boolean {
  return pinned || holdsOwn;
}

/**
 * Whether the Sidebar draws `agent` under the Orchestrator row, as the
 * orchestrator's work, rather than among the person's rows. Managed, and the
 * person not in direct talk with it: one they are talking with themselves
 * is one they are looking at, so it stands among their rows, with their
 * treatment (unread marks), until direct talk ends. The one rule every
 * reader of the two sections uses, so the rows drawn and the order walked
 * cannot disagree.
 */
export function orchestratorsAgent(agent: SidedAgent): boolean {
  return agent.managed === true && agent.direct !== true;
}

/**
 * Why `agent` is owed a look by the person, or nothing: the orchestrator's
 * work is not theirs to read, so it has no unread mark and is in no count.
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
 * Whether `agent`, in `workspace`, is the orchestrator's own: the
 * orchestrator agent and the helpers in its Workspace (its forks, its leader
 * turns), or one it manages (`orchestratorsAgent`) — what the Orchestrator
 * row is and draws under it (`orchestratorItems`). What the person is told
 * of them is the escalations they raise, never their turns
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
 * A Workspace with an agent of the person's own in it (one not the
 * orchestrator's, `orchestratorsAgent`): among the person's rows with
 * those agents, whoever opened it. A managed one is drawn under the
 * Orchestrator row too, with the orchestrator's agents. Being among the
 * person's rows (`sidebarWorkspaces(...).rows`) is what keeps a Workspace
 * open once its last agent has gone (`model/unheldWorkspaces.ts`):
 * one here only for the person's agents — the orchestrator let go of it
 * (the done sweep's `release`), or DevHub opened it for a session it
 * resumed — is closed once they have gone.
 */
export function holdsOwnAgents(
  workspace: Pick<SidedWorkspace, "agents">,
): boolean {
  return (workspace.agents ?? []).some((agent) => !orchestratorsAgent(agent));
}

/**
 * Every Workspace in the order main walks the Sidebar: the Orchestrator
 * row's, the Workspaces under it, Scratch, then the person's rows. The one
 * list `Cmd+Q N`/`]`, the tab picker, the Task Manager and a close's landing
 * read, so none of them can leave a Workspace out.
 */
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
 * Of a Workspace's Agents, those that stand on their own: a row, a tab and an entry of
 * every list each. One shown in another Agent's conversation (`parent`) is
 * listed there, as a subagent is, and nowhere else. The one list every list
 * of Agents is made from: the Sidebar's rows, the tab order, the pickers and
 * the chords that walk them.
 */
export function listedAgents<
  A extends { readonly parent?: string | undefined },
>(agents: readonly A[]): readonly A[] {
  return agents.filter((agent) => agent.parent === undefined);
}

/** Which of a Workspace's Agents a row lists: the managed ones, or the person's own. */
export type ListedAgents = "orchestrator" | "own";

/**
 * The Agents drawn under one row of their Workspace, in its order: on `side`,
 * or all of them where the Workspace has one row. The orchestrator agent is
 * none of them: its row is its own.
 */
export function agentsOfRow<
  A extends SidedAgent & Pick<AgentSnapshot, "id" | "parent">,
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
 * of its row goes over (`agentsOfRow`). A Workspace's Agents stand in two places when some of
 * them are the orchestrator's work (`orchestratorsAgent`), and one drawn
 * elsewhere is no neighbour; nor is the orchestrator agent, whose row is its
 * own. The helpers in the Orchestrator's Workspace are one run, whoever
 * manages them.
 */
export function agentLane<
  A extends SidedAgent & Pick<AgentSnapshot, "id" | "parent">,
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

/** One row of the Sidebar's tree: a Workspace's own row, or one of its Agents. All the selection can be on, but the Orchestrator's row. */
export type SidebarRow = Exclude<
  NavigationContext,
  { readonly kind: "orchestrator" }
>;

/** The Workspaces in the order the Sidebar draws them, whatever its shape. */
export function workspacesAsListed<W extends SidedWorkspace>(
  places: Parameters<typeof sidebarWorkspaces<W>>[0],
): readonly W[] {
  return sidebarOrder(sidebarWorkspaces(places));
}

/**
 * The tab order: every row of the tree, of both kinds, each Workspace
 * followed by its Agents (`listedAgents`), over Workspaces already in the order the Sidebar
 * draws them (Scratch first — see `sidebarWorkspaces`).
 *
 * The one list `Cmd+Q N`/`P` and `]`/`[` walk and a Workspace's close lands
 * by (`landingTab`), so where you go next and where a close puts you cannot come
 * to disagree. An Agent's close lands by the same function over its own
 * Workspace alone, so it stays in that Workspace.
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
 * Where a tab stands in the tab order, or nothing when it is no row of it.
 *
 * Every tab stands on its own row — an editor on its Workspace's, an Agent on
 * its own — and nowhere else. The place on screen need not be a row of the
 * list asked: the Orchestrator row's Workspace is drawn as that row, a
 * Workspace that is the orchestrator's alone is no entry of the person's, and
 * one nothing holds is drawn nowhere until it is closed.
 */
export function tabPosition(
  tabs: readonly SidebarRow[],
  tab: SidebarRow,
): number | undefined {
  const at = tabs.findIndex((candidate) => sameContext(candidate, tab));
  return at < 0 ? undefined : at;
}

/**
 * Where the selection lands when the row it was on is gone: **on the next row
 * of what held it, and on the previous one when there is no next.** Nothing
 * when no row of `rows` stands.
 *
 * `rows` is the rows of what held the one that went, as they stood before
 * (`tabOrder`); `stands` says which of them are still there. The Orchestrator
 * row's Workspace, and its agent, are drawn as that row, so landing on either
 * lands on the row.
 *
 * The one rule for every way a row goes: closed or exited while DevHub runs
 * (`AppModel.repairSelection`), left out of what is written to `state.json`,
 * not read or not brought back from it (`landedIn`).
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

/** Whether a tab is the Orchestrator's own: its Workspace's, or its Agent's. */
export function isOrchestratorsTab(
  tab: SidebarRow,
  of: OrchestratorsOwn,
): boolean {
  return tab.kind === "workspace"
    ? tab.workspaceId === of.orchestratorWorkspaceId
    : tab.agentId === of.orchestratorAgentId;
}

/**
 * Where the selection stands when some of what `was` there may have gone:
 * where it was while that is there (`stands`), and an Agent that went lands by
 * the one rule (`landingTab`) in its Workspace.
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
 * The Workspace a page or the model stands in: its row's, its Agent's, or the
 * Orchestrator row's own (`orchestratorWorkspaceId`), whose board's Terminal
 * and Editor tabs are that Workspace's pages: a command on the Workspace in
 * view acts on it there as from any Workspace's.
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
