/**
 * Dragging a row to somewhere else in the Sidebar: which row is under the
 * pointer, which half of it, and therefore which gap it means. Where a row may
 * go is `model/workspaceOrder.ts`'s, for the pointer and the keyboard alike.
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
  gapBefore,
  moveAgent,
  moveWorkspace,
  placeAgent,
  placeWorkspace,
  siblingsOf,
  type MoveDirection,
  type Gap,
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

/** A row, as a place to drop another. */
export type Row = DragSource;

export const sameRow = (one: Row, other: Row): boolean =>
  one.kind === other.kind && one.id === other.id;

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
): readonly Row[] {
  if (source.kind === "agent")
    return agentLaneOf(snapshot, source).map((id) => ({
      kind: "agent",
      id,
      workspaceId: source.workspaceId,
    }));
  return siblingsOf(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
  ).map(({ id }) => ({ kind: "workspace", id }));
}

export type RowHalf = "top" | "bottom";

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
 * Anything else is no gap: a group is never split and an Agent never leaves
 * its Workspace.
 */
export function gapOver(
  snapshot: AppSnapshotWire,
  source: DragSource,
  lane: readonly Row[],
  over: Row,
  half: RowHalf,
): Gap<Row> | undefined {
  const within = lane.findIndex((row) => sameRow(row, over));
  if (within >= 0) return gapBefore(lane[half === "top" ? within : within + 1]);
  const first = lane[0];
  if (first === undefined) return undefined;
  const start: Gap<Row> = { kind: "before", row: first };
  if (source.kind === "agent")
    return over.id === source.workspaceId ? start : undefined;
  const rows = sidebarWorkspaces(snapshot).rows;
  const indexOf = ({ id }: Row) => rows.findIndex((row) => row.id === id);
  if (over.id === snapshot.scratchWorkspaceId)
    return indexOf(first) === 0 ? start : undefined;
  const at = indexOf(over);
  const group = rows[at]?.groupKey;
  if (group === undefined) return undefined;
  const kin = lane.filter((row) => rows[indexOf(row)]?.groupKey === group);
  if (kin.length === 0) return undefined;
  const above = kin.findLast((row) => indexOf(row) < at);
  // After the group whose head is above this row: the next row of the lane.
  return gapBefore(
    above === undefined ? kin[0] : lane[lane.indexOf(above) + 1],
  );
}

/**
 * Which gap a pointer at `clientY` means when it is over no row at all (the
 * empty space under the last row, the band above the first, the rule between
 * Scratch and the workspaces): whatever the distance, below the list is the end
 * and above it the start.
 */
export function gapAtY(
  lane: readonly { readonly row: Row; readonly rect: DOMRect }[],
  clientY: number,
): Gap<Row> {
  return gapBefore(
    lane.find(({ rect }) => halfOf(rect, clientY) === "top")?.row,
  );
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

/** `gap` among the rows `idOf` knows; undefined where its row is none of them. */
function gapAmong<Id>(
  gap: Gap<Row>,
  idOf: (row: Row) => Id | undefined,
): Gap<Id> | undefined {
  if (gap.kind === "end") return gap;
  const id = idOf(gap.row);
  return id === undefined ? undefined : { kind: "before", row: id };
}

/**
 * Nothing for a row let go in the gap it was already in: an intent would put a
 * revision on the wire for a gesture that changed nothing.
 */
export function dropIntent(
  snapshot: AppSnapshotWire,
  source: DragSource,
  gap: Gap<Row>,
): Reordering | undefined {
  if (source.kind === "agent") {
    const at = gapAmong(gap, (row) =>
      row.kind === "agent" ? row.id : undefined,
    );
    if (at === undefined) return undefined;
    const order = placeAgent(
      agentsOf(snapshot, source.workspaceId),
      agentLaneOf(snapshot, source),
      source.id,
      at,
    );
    return agentsReordered(source.workspaceId, order);
  }
  const at = gapAmong(gap, (row) =>
    row.kind === "workspace" ? row.id : undefined,
  );
  if (at === undefined) return undefined;
  const order = placeWorkspace(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
    at,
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
