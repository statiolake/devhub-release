/**
 * Dragging a row to somewhere else in the Sidebar: which row is under the
 * pointer, which half of it, and therefore which gap it means. Where a row may
 * go is `model/workspaceOrder.ts`'s, for the pointer and the keyboard alike.
 *
 * A list of n rows has n+1 gaps: a gap is "in front of this row", and the
 * bottom of the list is `undefined`, as `placeWorkspace` and `placeAgent` take
 * it.
 */

import type { UserIntent } from "../../../model/intents";
import type { Edges } from "../../../model/geometry";
import type { AgentId, WorkspaceId } from "../../../model/ids";
import { workspaceById, workspaceOfAgent } from "../../../ipc/snapshotReading";
import { readTreeItem } from "./treeItem";
import {
  agentLane,
  listedAgents,
  sidebarWorkspaces,
} from "../../../model/sidebarOrder";
import { type AppSnapshotWire } from "../../../ipc/appShell";
import {
  moveAgent,
  moveWorkspace,
  placeAgent,
  placeWorkspace,
  siblingsOf,
  type MoveDirection,
  type RowId,
} from "../../../model/workspaceOrder";

/**
 * Scratch never is: it is the first row by definition, not by arrangement, so
 * it is not in `sidebarWorkspaces(snapshot).rows`.
 */
export type DragSource =
  | { readonly kind: "workspace"; readonly id: WorkspaceId }
  | {
      readonly kind: "agent";
      readonly id: AgentId;
      readonly workspaceId: WorkspaceId;
    };

function agentsOf(
  snapshot: AppSnapshotWire,
  workspaceId: WorkspaceId,
): readonly AgentId[] {
  const workspace = workspaceById(snapshot, workspaceId);
  return workspace === undefined
    ? []
    : listedAgents(workspace.agents).map((agent) => agent.id);
}

/** The Agents' rows an Agent's row is drawn with, which it moves among. */
function agentLaneOf(
  snapshot: AppSnapshotWire,
  source: Extract<DragSource, { readonly kind: "agent" }>,
): readonly AgentId[] {
  const workspace = workspaceById(snapshot, source.workspaceId);
  return workspace === undefined
    ? []
    : agentLane(workspace, source.id, snapshot);
}

/**
 * The rows this one may be dropped among, in the order they are drawn: a
 * worktree within its repository's group, a repository (carrying its worktrees)
 * among the others, an Agent among its Workspace's. Itself included, or "the
 * gap in front of the row below me" would not exist.
 */
export function dropLane(
  snapshot: AppSnapshotWire,
  source: DragSource,
): readonly RowId[] {
  if (source.kind === "agent") return agentLaneOf(snapshot, source);
  return siblingsOf(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
  ).map((workspace) => workspace.id);
}

export type RowHalf = "top" | "bottom";

/** `"none"` is a row that is not a place this may be dropped. */
export function gapUnder(
  lane: readonly RowId[],
  rowId: RowId,
  half: RowHalf,
): RowId | undefined | "none" {
  const at = lane.indexOf(rowId);
  if (at < 0) return "none";
  if (half === "top") return rowId;
  return at + 1 < lane.length ? lane[at + 1] : undefined;
}

/**
 * Which gap the pointer means over *any* row, forgiving where the group rules
 * allow it, the way a file tree or a browser's tabs are. A row that is not in
 * the lane, but belongs to a group in it, still means a gap of the lane:
 * - A worktree row under a repository that is moving among repositories means
 *   the gap *after* its group. Over the last group's last worktree, the bottom
 *   of the list, nothing else could mean "move to the end".
 * - A repository's own row, over which one of its worktrees is dragged, is
 *   above every gap that worktree may use: it means the first of them. So does
 *   an Agent's own Workspace's row.
 * - Scratch, above every other row, is the start of the list for a row that
 *   moves among the top-level rows.
 *
 * Anything else is `"none"`: a group is never split and an Agent never leaves
 * its Workspace.
 */
export function gapOver(
  snapshot: AppSnapshotWire,
  source: DragSource,
  lane: readonly RowId[],
  rowId: RowId,
  half: RowHalf,
): RowId | undefined | "none" {
  if (lane.includes(rowId)) return gapUnder(lane, rowId, half);
  if (lane.length === 0) return "none";
  if (source.kind === "agent") {
    return rowId === source.workspaceId ? lane[0] : "none";
  }
  const rows = sidebarWorkspaces(snapshot).rows;
  if (rowId === snapshot.scratchWorkspaceId) {
    return lane[0] === rows[0]?.id ? lane[0] : "none";
  }
  const at = rows.findIndex((row) => row.id === rowId);
  const target = rows[at];
  if (target === undefined) return "none";
  const groupOf = (id: RowId) => rows.find((row) => row.id === id)?.groupKey;
  const group = target.groupKey;
  const kin = lane.filter((id) => groupOf(id) === group);
  if (kin.length === 0) return "none";
  const indexOf = (id: RowId) => rows.findIndex((row) => row.id === id);
  const before = kin.filter((id) => indexOf(id) < at);
  if (before.length === 0) return kin[0];
  // After the group whose head is above this row: the next row of the lane.
  const head = before.at(-1)!;
  const next = lane.indexOf(head) + 1;
  return next < lane.length ? lane[next] : undefined;
}

/**
 * Which gap a pointer at `clientY` means when it is over no row at all (the
 * empty space under the last row, the band above the first, the rule between
 * Scratch and the workspaces): whatever the distance, below the list is the end
 * and above it the start.
 */
export function gapAtY(
  lane: readonly { readonly id: RowId; readonly rect: DOMRect }[],
  clientY: number,
): RowId | undefined {
  for (const { id, rect } of lane) {
    if (halfOf(rect, clientY) === "top") return id;
  }
  return undefined;
}

/**
 * How far to scroll a list a drag is near the edge of, this event: towards
 * the edge, faster the nearer, within `zone` pixels of it; nothing otherwise.
 */
export function edgeScroll(
  region: Pick<Edges, "top" | "bottom">,
  clientY: number,
  zone = 28,
  most = 12,
): number {
  const pace = (depth: number) =>
    Math.ceil((most * Math.min(zone, depth)) / zone);
  if (clientY < region.top + zone) {
    return -pace(region.top + zone - clientY);
  }
  if (clientY > region.bottom - zone) {
    return pace(clientY - (region.bottom - zone));
  }
  return 0;
}

export function halfOf(rect: DOMRect, clientY: number): RowHalf {
  return clientY < rect.top + rect.height / 2 ? "top" : "bottom";
}

type Reordering = Extract<
  UserIntent,
  { kind: "reorder_workspaces" | "reorder_agents" }
>;

const agentsReordered = (
  workspaceId: WorkspaceId,
  order: ReturnType<typeof placeAgent>,
): Reordering | undefined =>
  order === undefined
    ? undefined
    : { kind: "reorder_agents", workspaceId, order };
const workspacesReordered = (
  order: ReturnType<typeof placeWorkspace>,
): Reordering | undefined =>
  order === undefined ? undefined : { kind: "reorder_workspaces", order };

/**
 * Nothing for a row let go in the gap it was already in: an intent would put a
 * revision on the wire for a gesture that changed nothing.
 */
export function dropIntent(
  snapshot: AppSnapshotWire,
  source: DragSource,
  before: RowId | undefined,
): Reordering | undefined {
  if (source.kind === "agent") {
    const order = placeAgent(
      agentsOf(snapshot, source.workspaceId),
      agentLaneOf(snapshot, source),
      source.id,
      before,
    );
    return agentsReordered(source.workspaceId, order);
  }
  const order = placeWorkspace(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
    before,
  );
  return workspacesReordered(order);
}

/**
 * A row from the id the tree walks it by (`treeItem.ts`), so that `Alt+↑` acts
 * on the row the keyboard is *on* rather than on the one that is selected.
 */
export function sourceOfTreeItem(
  snapshot: AppSnapshotWire,
  treeItemId: string,
): DragSource | undefined {
  const item = readTreeItem(treeItemId);
  if (item?.kind !== "agent")
    return item && { kind: item.kind, id: item.workspaceId };
  const { agentId: id } = item;
  const owner = workspaceOfAgent(snapshot, id);
  return owner === undefined
    ? undefined
    : { kind: "agent", id, workspaceId: owner.id };
}

/**
 * One step up or down, as the intent it comes to. Nothing at the ends of the
 * range.
 */
export function moveIntent(
  snapshot: AppSnapshotWire,
  source: DragSource,
  direction: MoveDirection,
): Reordering | undefined {
  if (source.kind === "agent") {
    const order = moveAgent(
      agentsOf(snapshot, source.workspaceId),
      agentLaneOf(snapshot, source),
      source.id,
      direction,
    );
    return agentsReordered(source.workspaceId, order);
  }
  const order = moveWorkspace(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
    direction,
  );
  return workspacesReordered(order);
}
