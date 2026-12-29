/**
 * The id a row of the Sidebar's tree is walked by, and what it names. A
 * Workspace drawn in both places has two rows, and the person's is `own`, so
 * that each is a row of its own to the keyboard and the glide.
 */

import { agentIdWritten, workspaceIdWritten } from "../../../model/ids";
import type { SidebarRow } from "../../../model/sidebarOrder";

type TreeItemKind = "workspace" | "own" | "agent";

export function treeItemId(kind: TreeItemKind, id: string): string {
  return `${kind}:${id}`;
}

/** Undefined: a row that is neither a Workspace nor an Agent. */
export function readTreeItem(item: string): SidebarRow | undefined {
  const [, kind, id] = /^(workspace|own|agent):(.*)$/su.exec(item) ?? [];
  if (kind === "agent") {
    const agent = agentIdWritten(id);
    return agent === undefined ? undefined : { kind, agentId: agent };
  }
  const workspace = workspaceIdWritten(id);
  return workspace === undefined
    ? undefined
    : { kind: "workspace", workspaceId: workspace };
}

/** The tree's row `target` is in, if it is in one. */
export const treeItemUnder = (
  target: EventTarget | null,
): HTMLButtonElement | null =>
  (target as Element | null)?.closest<HTMLButtonElement>(
    "[data-tree-item-id]",
  ) ?? null;
