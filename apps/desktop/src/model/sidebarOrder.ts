/**
 * The order of the Sidebar: which Workspaces and Agents it lists, in which
 * section and in what order. The one statement of it, read by the page that
 * draws the rows, by the model that lands a close and by the chords and the
 * pickers that walk them.
 */

import type { Workspace } from "./workspace.js";
import type { Agent } from "./agent.js";
import type { UnreadReason } from "./agentStatus.js";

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

/**
 * The Workspaces in the order the Sidebar lists them: Scratch first, as entry
 * 1, then every other Workspace in the snapshot's order.
 *
 * The one statement of "Scratch is entry 1", shared by the page that draws
 * the rows and the chord layer that counts them, so a digit and the row it
 * names cannot come to disagree. A snapshot whose Scratch is not among its
 * Workspaces is a broken snapshot, and it throws.
 */
export function sidebarWorkspaces<W extends SidedWorkspace>(snapshot: {
  readonly workspaces: readonly W[];
  readonly scratchWorkspaceId: string;
  readonly orchestratorWorkspaceId?: string | undefined;
}): {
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
} {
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
    rows: rest.filter(
      (workspace) => workspace.pinned === true || holdsOwnAgents(workspace),
    ),
  };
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
): UnreadReason | undefined {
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
  snapshot: { readonly orchestratorWorkspaceId?: string | undefined },
  workspace: { readonly id: string },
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
 * open once its last agent has gone (`main/shell/unheldWorkspaces.ts`):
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
export function sidebarOrder<W>(parts: {
  readonly scratch: W;
  readonly orchestrator: W | undefined;
  readonly managed: readonly W[];
  readonly rows: readonly W[];
}): readonly W[] {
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

/**
 * One row of the Sidebar's tree: a Workspace's own row, or one of its Agents.
 * Generic over the id types so the model, whose ids are branded, and the
 * pages and chords, whose ids are plain strings, read the same list.
 */
export type TabOf<W extends string, A extends string> =
  | { readonly kind: "workspace"; readonly workspaceId: W }
  | { readonly kind: "agent"; readonly agentId: A };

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
export function tabOrder<W extends string, A extends string>(
  workspaces: readonly {
    readonly id: W;
    readonly agents: readonly {
      readonly id: A;
      readonly parent?: string | undefined;
    }[];
  }[],
): readonly TabOf<W, A>[] {
  return workspaces.flatMap((workspace): TabOf<W, A>[] => [
    { kind: "workspace", workspaceId: workspace.id },
    ...listedAgents(workspace.agents).map(
      (agent): TabOf<W, A> => ({ kind: "agent", agentId: agent.id }),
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
export function tabPosition<W extends string, A extends string>(
  tabs: readonly TabOf<W, A>[],
  tab: TabOf<W, A>,
): number | undefined {
  const at = tabs.findIndex((candidate) =>
    candidate.kind === "workspace"
      ? tab.kind === "workspace" && tab.workspaceId === candidate.workspaceId
      : tab.kind === "agent" && tab.agentId === candidate.agentId,
  );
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
export function landingTab<W extends string, A extends string>(
  rows: readonly TabOf<W, A>[],
  gone: TabOf<W, A>,
  stands: (tab: TabOf<W, A>) => boolean,
  orchestrators: {
    readonly orchestratorWorkspaceId?: string | undefined;
    readonly orchestratorAgentId?: string | undefined;
  } = {},
): SelectionPlace<W, A> | undefined {
  // What was selected and is no row of it: the first one that stands.
  const at = tabPosition(rows, gone) ?? -1;
  const row =
    rows.slice(at + 1).find(stands) ??
    rows.slice(0, Math.max(at, 0)).reverse().find(stands);
  if (row === undefined) return undefined;
  const isTheRow =
    row.kind === "workspace"
      ? row.workspaceId === orchestrators.orchestratorWorkspaceId
      : row.agentId === orchestrators.orchestratorAgentId;
  return isTheRow ? { kind: "orchestrator" } : row;
}

/** What the selection names: a row, or the Orchestrator's. */
export type SelectionPlace<W extends string, A extends string> =
  | TabOf<W, A>
  | { readonly kind: "orchestrator" };

/**
 * Where the selection stands when some of what `was` there may have gone:
 * where it was while that is there (`stands`), and an Agent that went lands by
 * the one rule (`landingTab`) in its Workspace.
 *
 * Nothing when its Workspace went too: which row comes after a Workspace's is
 * the Sidebar's grouping, which is git's answer (`AppSnapshot.workspaceOrder`)
 * and not in what is asked here.
 */
export function landedIn<W extends string, A extends string>(
  selected: SelectionPlace<W, A>,
  was: Parameters<typeof tabOrder<W, A>>[0],
  stands: (tab: TabOf<W, A>) => boolean,
  orchestrators?: Parameters<typeof landingTab<W, A>>[3],
): SelectionPlace<W, A> | undefined {
  // The row is always there, whatever the mode and with no orchestrator.
  if (selected.kind === "orchestrator" || stands(selected)) return selected;
  if (selected.kind === "workspace") return undefined;
  const owner = was.find((workspace) =>
    workspace.agents.some((agent) => agent.id === selected.agentId),
  );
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
  standing: {
    readonly workspaces: readonly One[];
    readonly orchestratorWorkspaceId?: string | undefined;
    readonly selection: { readonly context: SelectionPlace<string, string> };
  },
  /** Where, when it is not the selection (a page's own place). */
  context: SelectionPlace<string, string> = standing.selection.context,
): One | undefined {
  return standing.workspaces.find((workspace) =>
    context.kind === "agent"
      ? workspace.agents.some((agent) => agent.id === context.agentId)
      : workspace.id ===
        (context.kind === "workspace"
          ? context.workspaceId
          : standing.orchestratorWorkspaceId),
  );
}
