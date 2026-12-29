/**
 * Dragging a row to somewhere else in the Sidebar.
 *
 * **The rule about where a row may go is not here.** It is in
 * `model/workspaceOrder.ts`, which is the same rule `Alt+↑` steps through and
 * the same rule the projection applies — so a drop the pointer cannot make is a
 * step the keyboard cannot take either, and neither of them can produce an
 * order the list would silently undo. What is here is only the part that is
 * about a pointer: which row is under it, which half of that row, and therefore
 * which gap between rows it means.
 *
 * # A gap is named by the row after it
 *
 * A list of n rows has n+1 gaps, and only n of them can be named by a row. So a
 * gap is "in front of this row", and the one gap left over — the bottom of the
 * list — is `undefined`. That is the same spelling `placeWorkspace` and
 * `placeAgent` take, which is why nothing has to be translated between the
 * pointer and the model.
 *
 * # Only the rows a row may land among are targets
 *
 * Not every row is a place to drop. A worktree may move within its repository's
 * group and nowhere else; a repository moves among the other repositories,
 * carrying its worktrees; an Agent moves among the Agents of its own workspace;
 * and Scratch does not move at all. So the rows that are not siblings of what
 * is being dragged are not targets, and the Sidebar dims them — the lit part of
 * the list *is* the range, which is a thing a person can see rather than a rule
 * they have to be told.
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
 * What is being dragged.
 *
 * A workspace row or an Agent row, which are the only two kinds of row that
 * move. Scratch is not one of them and never becomes one: it is the first row
 * by definition, not by arrangement, so every Workspace lane and every order
 * sent is over `sidebarWorkspaces(snapshot).rows`, which it is not in.
 */
export type DragSource =
  | { readonly kind: "workspace"; readonly id: WorkspaceId }
  | {
      readonly kind: "agent";
      readonly id: AgentId;
      readonly workspaceId: WorkspaceId;
    };

/** Every row of a group, in order — a group being contiguous on screen. */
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
 * The rows this one may be dropped among, in the order they are drawn.
 *
 * Itself included: it is one of its own siblings, and leaving it out would make
 * "the gap in front of the row below me" a gap that does not exist.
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

/** The half of a row the pointer is over. */
export type RowHalf = "top" | "bottom";

/**
 * Which gap the pointer means, given the row it is over and where in it.
 *
 * The top half of a row is the gap in front of it and the bottom half is the
 * gap behind it, which is the gap in front of the *next* row — and at the end
 * of the range there is no next row, which is the bottom gap and is
 * `undefined`. `"none"` is a row that is not a place this may be dropped.
 */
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
 * Which gap the pointer means over *any* row — forgiving where the group rules
 * allow it, the way a file tree or a browser's tabs are.
 *
 * A row of the lane is `gapUnder`. A row that is not, but belongs to a group in
 * the lane, still means a gap of that lane rather than nothing:
 *
 * - A worktree row under a repository that is moving among repositories is
 *   part of that repository's group on screen, so it means the gap *after* the
 *   group — and the last group's last worktree, which is the bottom of the
 *   list, is the end. Nothing else could have meant "move to the end" there:
 *   the visually last row was not a place to drop at all.
 * - A repository's own row, over which one of its worktrees is being dragged,
 *   is above every gap that worktree may use: it means the first of them.
 * - An Agent dragged over its own Workspace's row means the first of its
 *   Agents, symmetrically with the end.
 * - Scratch, above every other row, is the top edge: the start of the list
 *   for a row that moves among the top-level rows.
 *
 * Anything else — another group, another Workspace's Agents — is still
 * `"none"`: a group is never split and an Agent never leaves its Workspace.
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
  // Scratch, the row above every other: the top edge, for a row that moves
  // among the top-level rows — the start of the list.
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
 * Which gap a pointer at `clientY` means when it is over no row at all — the
 * empty space under the last row, the band above the first, the rule between
 * Scratch and the workspaces — given where the lane's rows are drawn.
 *
 * A gap is in front of the first row whose middle is below the pointer, and
 * under all of them is the end: so anywhere below the list is "move to the
 * end" and anywhere above it is "move to the start", whatever the distance.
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
  if (clientY < region.top + zone) {
    const depth = Math.min(zone, region.top + zone - clientY);
    return -Math.ceil((most * depth) / zone);
  }
  if (clientY > region.bottom - zone) {
    const depth = Math.min(zone, clientY - (region.bottom - zone));
    return Math.ceil((most * depth) / zone);
  }
  return 0;
}

/** Which half of a row a pointer at `clientY` is in. */
export function halfOf(rect: DOMRect, clientY: number): RowHalf {
  return clientY < rect.top + rect.height / 2 ? "top" : "bottom";
}

/**
 * The intent a drop comes to, or nothing when it comes to nothing.
 *
 * Nothing is a real answer, and the ordinary one: a row let go in the gap it
 * was already in has not moved, and raising an intent for it would put a
 * revision on the wire for a gesture that changed the list not at all.
 */
export function dropIntent(
  snapshot: AppSnapshotWire,
  source: DragSource,
  before: RowId | undefined,
):
  | Extract<UserIntent, { type: "reorder_workspaces" | "reorder_agents" }>
  | undefined {
  if (source.kind === "agent") {
    const order = placeAgent(
      agentsOf(snapshot, source.workspaceId),
      agentLaneOf(snapshot, source),
      source.id,
      before,
    );
    return order === undefined
      ? undefined
      : {
          type: "reorder_agents",
          workspaceId: source.workspaceId,
          order,
        };
  }
  const order = placeWorkspace(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
    before,
  );
  return order === undefined
    ? undefined
    : { type: "reorder_workspaces", order };
}

/**
 * A row from the id the tree walks it by (`treeItem.ts`).
 *
 * The Sidebar's roving tab stop already identifies a row this way, and reusing
 * it is what lets `Alt+↑` act on the row the keyboard is *on* rather than on
 * the row that happens to be selected — which in a tree a person is walking are
 * two different rows.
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
 * One step up or down, as the intent it comes to.
 *
 * The keyboard's whole half of rearranging, and it is the drop rule with the
 * gap chosen for it: `moveWorkspace` and `moveAgent` are `placeWorkspace` and
 * `placeAgent` aimed at the neighbouring gap, so a step the pointer could not
 * have made is a step this cannot make either. Nothing at the ends of the
 * range, which is a no-op and not a wrap — one keystroke that jumped the length
 * of the Sidebar would be a keystroke nobody could aim.
 */
export function moveIntent(
  snapshot: AppSnapshotWire,
  source: DragSource,
  direction: MoveDirection,
): ReturnType<typeof dropIntent> {
  if (source.kind === "agent") {
    const order = moveAgent(
      agentsOf(snapshot, source.workspaceId),
      agentLaneOf(snapshot, source),
      source.id,
      direction,
    );
    return order === undefined
      ? undefined
      : { type: "reorder_agents", workspaceId: source.workspaceId, order };
  }
  const order = moveWorkspace(
    sidebarWorkspaces(snapshot).rows,
    (workspace) => workspace.groupKey,
    source.id,
    direction,
  );
  return order === undefined
    ? undefined
    : { type: "reorder_workspaces", order };
}
