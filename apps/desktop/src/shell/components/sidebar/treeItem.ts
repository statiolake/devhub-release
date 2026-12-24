/**
 * The id a row of the Sidebar's tree is walked by, and what it names. A
 * Workspace drawn in both places has two rows, and the person's is `own`, so
 * that each is a row of its own to the keyboard and the glide.
 */

type TreeItemKind = "workspace" | "own" | "agent";

export function treeItemId(kind: TreeItemKind, id: string): string {
  return `${kind}:${id}`;
}

/** Undefined: a row that is neither a Workspace nor an Agent. */
export function readTreeItem(
  item: string,
): { readonly kind: "workspace" | "agent"; readonly id: string } | undefined {
  const [, kind, id] = /^(workspace|own|agent):(.*)$/su.exec(item) ?? [];
  if (kind === undefined || id === undefined) return undefined;
  return { kind: kind === "agent" ? "agent" : "workspace", id };
}
