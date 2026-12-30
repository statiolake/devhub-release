/**
 * The id a row of the Sidebar's tree is walked by, and what it names. A
 * Workspace drawn in both places has two rows, and the person's is `own`, so
 * that each is a row of its own to the keyboard and the glide.
 */

import { type AgentId, type WorkspaceId, readId } from "../../../model/ids";
import type { SidebarRow } from "../../../model/sidebarOrder";

export const TREE_ITEM = "[data-tree-item-id]";

type TreeItemKind = "workspace" | "own" | "agent";

export function treeItemId(kind: TreeItemKind, id: string): string {
  return `${kind}:${id}`;
}

/** Undefined: a row that is neither a Workspace nor an Agent. */
export function readTreeItem(item: string): SidebarRow | undefined {
  const [, kind, id] = /^(workspace|own|agent):(.*)$/su.exec(item) ?? [];
  if (kind === "agent") {
    const agent = readId<AgentId>(id);
    return agent === undefined ? undefined : { kind, agentId: agent };
  }
  const workspace = readId<WorkspaceId>(id);
  return workspace === undefined
    ? undefined
    : { kind: "workspace", workspaceId: workspace };
}

export const treeItemUnder = (
  target: EventTarget | null,
): HTMLButtonElement | null =>
  (target as Element | null)?.closest<HTMLButtonElement>(TREE_ITEM) ?? null;
