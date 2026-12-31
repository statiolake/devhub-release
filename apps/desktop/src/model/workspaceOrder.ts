/**
 * The order Workspaces are in, wherever they are listed or stepped through: the
 * projection carries it (`snapshotWire`), and nobody sorts them a second time.
 *
 * The automatic order keeps a repository's worktrees together, the repository
 * first (git gives them all the same main worktree), and is by name otherwise,
 * since a person looking for a row is looking for a name.
 *
 * What the person arranged (`EntryOrder`) permutes it and is never a second
 * grouping: the grouping is put back on the result, so no state file can part a
 * worktree from its repository, and there is no order this cannot read. A row
 * it does not name goes after the one it follows automatically, not last: a
 * worktree opened after its repository was dragged to the top belongs under
 * that repository.
 */

import { moved } from "./moved.js";
import type { AgentId, WorkspaceId } from "./ids.js";
import { byName } from "./nameOrder.js";
import type { Sent } from "./sent.js";
import type { WorkspaceSnapshot } from "./appModel.js";

/**
 * What ordering needs to know of a Workspace: its `key` rather than its path
 * (`WorkspaceLocation`), which a local one's main worktree, as git names it, is
 * compared against.
 */
export type OrderableWorkspace = Sent<
  WorkspaceSnapshot,
  Record<"id" | "label" | "key", true>
>;

type GroupedWorkspace = Omit<OrderableWorkspace, "label">;

/**
 * The order a person put the rows in, top to bottom; empty: nobody has. An id
 * whose Workspace is not open is passed over rather than refused: closed and
 * opened again, it comes back where it was.
 */
export type EntryOrder = readonly WorkspaceId[];

/** A gap between rows, one more of them than of rows. */
export type Gap<Row> =
  | { readonly kind: "before"; readonly row: Row }
  /** Below the last. */
  | { readonly kind: "end" };

export const gapBefore = <Row>(row: Row | undefined): Gap<Row> =>
  row === undefined ? { kind: "end" } : { kind: "before", row };

/**
 * Which group a Workspace is in. A folder that is not a repository, or one
 * whose git could not be read this round, is a group of one and never merges
 * with anything.
 */
export function groupKeyFor(
  workspaceKey: string,
  mainWorktree: string | undefined,
): string {
  return mainWorktree ?? workspaceKey;
}

function automaticOrder<T extends OrderableWorkspace>(
  workspaces: readonly T[],
  groupKeyOf: (workspace: T) => string,
): readonly T[] {
  const groups = new Map<string, T[]>();
  for (const workspace of workspaces) {
    const groupKey = groupKeyOf(workspace);
    const group = groups.get(groupKey);
    if (group) group.push(workspace);
    else groups.set(groupKey, [workspace]);
  }

  const ordered = [...groups.entries()].map(([key, members]) => {
    const sorted = [...members].sort((left, right) => {
      // The repository itself leads its own group, whatever it is called.
      if (left.key === key) return -1;
      if (right.key === key) return 1;
      return byName(left.label, right.label);
    });
    return sorted;
  });

  // By the name a person sees at the top of the group.
  ordered.sort((left, right) =>
    byName(left[0]?.label ?? "", right[0]?.label ?? ""),
  );
  return ordered.flat();
}

function mergeOrder<T extends OrderableWorkspace>(
  automatic: readonly T[],
  explicit: EntryOrder,
): readonly T[] {
  const byId = new Map<WorkspaceId, T>(
    automatic.map((workspace) => [workspace.id, workspace]),
  );
  const merged: T[] = [];
  const placed = new Set<WorkspaceId>();
  for (const id of explicit) {
    const workspace = byId.get(id);
    if (!workspace || placed.has(id)) continue;
    placed.add(id);
    merged.push(workspace);
  }
  // `anchor` is where the row before this one in the automatic list ended up.
  // Walking forwards means each run of unnamed rows keeps its automatic order
  // and lands together, behind the named row it automatically follows.
  let anchor = -1;
  for (const workspace of automatic) {
    const at = merged.indexOf(workspace);
    if (at >= 0) {
      anchor = at;
      continue;
    }
    anchor += 1;
    merged.splice(anchor, 0, workspace);
  }
  return merged;
}

/**
 * Whatever order arrives, every group contiguous and every repository at the
 * head of its own.
 */
function regroup<T extends OrderableWorkspace>(
  merged: readonly T[],
  groupKeyOf: (workspace: T) => string,
): readonly T[] {
  const groups = new Map<string, T[]>();
  for (const workspace of merged) {
    const key = groupKeyOf(workspace);
    const group = groups.get(key);
    if (group) group.push(workspace);
    else groups.set(key, [workspace]);
  }
  return [...groups.entries()].flatMap(([key, members]) => {
    const head = members.findIndex((member) => member.key === key);
    if (head <= 0) return members;
    return [members[head], ...members.filter((_, at) => at !== head)];
  });
}

export function orderWorkspaces<T extends OrderableWorkspace>(
  workspaces: readonly T[],
  /**
   * The path of its repository's main worktree; undefined: not known
   * (`groupKeyFor`).
   */
  mainWorktreeOf: (workspace: T) => string | undefined,
  explicit: EntryOrder = [],
): readonly T[] {
  const groupKeyOf = groupKeyBy(mainWorktreeOf);
  const automatic = automaticOrder(workspaces, groupKeyOf);
  if (explicit.length === 0) return automatic;
  return regroup(mergeOrder(automatic, explicit), groupKeyOf);
}

/** Up the list, or down it. */
export type MoveDirection = -1 | 1;

function groupsOf<T extends GroupedWorkspace>(
  ordered: readonly T[],
  groupKeyOf: (workspace: T) => string,
): T[][] {
  const groups: T[][] = [];
  for (const workspace of ordered) {
    const last = groups.at(-1);
    if (last && groupKeyOf(last[0]) === groupKeyOf(workspace)) {
      last.push(workspace);
      continue;
    }
    groups.push([workspace]);
  }
  return groups;
}

/**
 * The rows a row moves among: those the Sidebar highlights as it drags, and
 * `Alt+↑` steps through. The row that leads a group is the group: it moves
 * among the other heads and takes its worktrees with it. Any other moves within
 * its own group, and never above the repository, which the grouping would undo.
 */
export function siblingsOf<T extends GroupedWorkspace>(
  /** As `orderWorkspaces` returned them. */
  ordered: readonly T[],
  mainWorktreeOf: (workspace: T) => string | undefined,
  workspaceId: WorkspaceId,
): readonly T[] {
  const { groupKeyOf, groups, at } = groupedWith(
    ordered,
    mainWorktreeOf,
    workspaceId,
  );
  const group = groups[at];
  if (!group) return [];
  if (group[0].id === workspaceId) return groups.map((one) => one[0]);
  // The head slot is the repository's, when it is open. Otherwise the first
  // worktree holds it only by being first, so another may take it, and then
  // that one is what moves the group.
  return groupKeyOf(group[0]) === group[0].key ? group.slice(1) : group;
}

/**
 * The whole order with a row put in front of its sibling `before`; `before`
 * undefined: last, the one gap no row can name. Undefined when the move may not
 * be made, or would leave the list as it is.
 *
 * The whole list, not a patch: a partial order would leave the rest to be
 * merged against an automatic list that has just been contradicted.
 */
export function placeWorkspace<T extends GroupedWorkspace>(
  ordered: readonly T[],
  mainWorktreeOf: (workspace: T) => string | undefined,
  workspaceId: WorkspaceId,
  gap: Gap<WorkspaceId>,
): EntryOrder | undefined {
  if (gap.kind === "before" && gap.row === workspaceId) return undefined;
  const { groupKeyOf, groups, at } = groupedWith(
    ordered,
    mainWorktreeOf,
    workspaceId,
  );
  if (at < 0) return undefined;
  const group = groups[at];
  const leads = group[0].id === workspaceId;

  const lane = leads ? groups : group;
  const laneAt = leads ? at : group.findIndex((one) => one.id === workspaceId);
  const idOf = (entry: T[] | T): WorkspaceId =>
    Array.isArray(entry) ? entry[0].id : entry.id;
  const floor = leads || groupKeyOf(group[0]) !== group[0].key ? 0 : 1;

  const moved = movedBefore(
    lane as readonly (T[] | T)[],
    laneAt,
    gap.kind === "end"
      ? lane.length
      : lane.findIndex((entry) => idOf(entry) === gap.row),
    floor,
  );
  if (moved === undefined) return undefined;
  if (leads) return (moved as T[][]).flat().map((one) => one.id);
  const regrouped = [...groups];
  regrouped[at] = moved as T[];
  return regrouped.flat().map((one) => one.id);
}

/**
 * The whole order with a row just opened put below the row the person was in,
 * where the automatic rule would put it wherever its name sorts. A group cannot
 * be split: a row that is a group of its own goes after the anchor's whole
 * group, and a worktree stays in its repository's, moved to below the anchor
 * only when that is in it too. Undefined when there is nothing to do.
 */
export function placeWorkspaceBelow<T extends GroupedWorkspace>(
  /** As they are drawn, the new one among them. */
  ordered: readonly T[],
  mainWorktreeOf: (workspace: T) => string | undefined,
  workspaceId: WorkspaceId,
  anchorId: WorkspaceId,
): EntryOrder | undefined {
  if (workspaceId === anchorId) return undefined;
  if (!ordered.some((one) => one.id === anchorId)) return undefined;
  const { groups, at: own } = groupedWith(ordered, mainWorktreeOf, workspaceId);
  if (own < 0) return undefined;
  const group = groups[own];
  if (group[0].id === workspaceId) {
    const others = groups.filter((_, at) => at !== own);
    const anchorAt = others.findIndex((one) =>
      one.some((member) => member.id === anchorId),
    );
    // The anchor is one of this group's own worktrees: the row leads them.
    if (anchorAt < 0) return undefined;
    return placeWorkspace(
      ordered,
      mainWorktreeOf,
      workspaceId,
      gapBefore(others[anchorAt + 1]?.[0].id),
    );
  }
  const rest = group.filter((member) => member.id !== workspaceId);
  const anchorAt = rest.findIndex((member) => member.id === anchorId);
  if (anchorAt < 0) return undefined;
  return placeWorkspace(
    ordered,
    mainWorktreeOf,
    workspaceId,
    gapBefore(rest[anchorAt + 1]?.id),
  );
}

/**
 * One step among its siblings. Undefined at either edge: wrapping would make
 * one keystroke jump the length of the Sidebar.
 */
export function moveWorkspace<T extends GroupedWorkspace>(
  ordered: readonly T[],
  mainWorktreeOf: (workspace: T) => string | undefined,
  workspaceId: WorkspaceId,
  direction: MoveDirection,
): EntryOrder | undefined {
  const siblings = siblingsOf(ordered, mainWorktreeOf, workspaceId);
  const at = siblings.findIndex((one) => one.id === workspaceId);
  if (at < 0) return undefined;
  const gap = stepTarget(
    siblings.map((one) => one.id),
    at,
    direction,
  );
  return gap && placeWorkspace(ordered, mainWorktreeOf, workspaceId, gap);
}

/** The gap one step over, if there is one. */
function stepTarget<Id>(
  ids: readonly Id[],
  at: number,
  direction: MoveDirection,
): Gap<Id> | undefined {
  if (direction === -1)
    return at === 0 ? undefined : { kind: "before", row: ids[at - 1] };
  // The gap after the neighbour below.
  return at >= ids.length - 1 ? undefined : gapBefore(ids[at + 2]);
}

/**
 * The order of all of the Workspace's Agents (`agentIds`) with one moved among
 * those drawn with it (`lane`, `agentLane`). The gap at the end of the lane is
 * after its last row, whatever of the Workspace's stands elsewhere.
 */
export function placeAgent(
  agentIds: readonly AgentId[],
  lane: readonly AgentId[],
  agentId: AgentId,
  gap: Gap<AgentId>,
): readonly AgentId[] | undefined {
  if (gap.kind === "before" && gap.row === agentId) return undefined;
  const at = agentIds.indexOf(agentId);
  if (at < 0) return undefined;
  return movedBefore(
    agentIds,
    at,
    gap.kind === "end"
      ? Math.max(...lane.map((one) => agentIds.indexOf(one))) + 1
      : agentIds.indexOf(gap.row),
  );
}

export function moveAgent(
  agentIds: readonly AgentId[],
  lane: readonly AgentId[],
  agentId: AgentId,
  direction: MoveDirection,
): readonly AgentId[] | undefined {
  const at = lane.indexOf(agentId);
  if (at < 0) return undefined;
  const gap = stepTarget(lane, at, direction);
  return gap && placeAgent(agentIds, lane, agentId, gap);
}

const groupKeyBy =
  <T extends GroupedWorkspace>(
    mainWorktreeOf: (workspace: T) => string | undefined,
  ) =>
  (workspace: T): string =>
    groupKeyFor(workspace.key, mainWorktreeOf(workspace));

/** `at`: the group `workspaceId` is in; -1: none. */
function groupedWith<T extends GroupedWorkspace>(
  ordered: readonly T[],
  mainWorktreeOf: (workspace: T) => string | undefined,
  workspaceId: WorkspaceId,
) {
  const groupKeyOf = groupKeyBy(mainWorktreeOf);
  const groups = groupsOf(ordered, groupKeyOf);
  const at = groups.findIndex((group) =>
    group.some((member) => member.id === workspaceId),
  );
  return { groupKeyOf, groups, at };
}

/** Where what stands at `at` of a list comes to, put in the gap before the one at `gap` (the list's length: after the last). */
export function placeInGap(at: number, gap: number): number {
  return gap > at ? gap - 1 : gap;
}

/**
 * `lane` with the row at `at` put in the gap before the one at `gap`. Undefined
 * where it already stands there, or above `floor`, which no row may take.
 */
function movedBefore<T>(
  lane: readonly T[],
  at: number,
  gap: number,
  floor = 0,
): T[] | undefined {
  const target = placeInGap(at, gap);
  if (gap < floor || target < floor || target === at) return undefined;
  return moved(lane, at, target);
}
