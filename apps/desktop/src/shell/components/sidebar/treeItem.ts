/**
 * The id a row of the Sidebar's tree is walked by, and what it names. A
 * Workspace drawn in both places has two rows, and the person's is `own`, so
 * that each is a row of its own to the keyboard and the glide.
 */

import {
  agentIdWritten,
  type AgentId,
  workspaceIdWritten,
  type WorkspaceId,
} from "../../../model/ids";

type TreeItemKind = "workspace" | "own" | "agent";

export function treeItemId(kind: TreeItemKind, id: string): string {
  return `${kind}:${id}`;
}

/** Undefined: a row that is neither a Workspace nor an Agent. */
export function readTreeItem(
  item: string,
):
  | { readonly kind: "workspace"; readonly id: WorkspaceId }
  | { readonly kind: "agent"; readonly id: AgentId }
  | undefined {
  const [, kind, id] = /^(workspace|own|agent):(.*)$/su.exec(item) ?? [];
  if (kind === "agent") {
    const agent = agentIdWritten(id);
    return agent === undefined ? undefined : { kind, id: agent };
  }
  const workspace = workspaceIdWritten(id);
  return workspace === undefined
    ? undefined
    : { kind: "workspace", id: workspace };
}

/** The tree's row `target` is in, if it is in one. */
export const treeItemUnder = (
  target: EventTarget | null,
): HTMLButtonElement | null =>
  (target as Element | null)?.closest<HTMLButtonElement>(
    "[data-tree-item-id]",
  ) ?? null;
