/**
 * A tmux window's layout (`#{window_layout}`) read as a layout tree node
 * (`layoutTree.ts`): how a Workspace's terminal from a build before step 3
 * (`docs/decisions/layout.md`) — a `ws-` session whose windows tmux laid
 * out — keeps its tabs and splits when its panes move into `devhub-pty`.
 *
 * The grammar is tmux's (`layout-custom.c`): a cell is `WxH,X,Y` followed
 * by `,N` (a pane, its id without the `%`), `{…}` (cells left to right) or
 * `[…]` (cells top to bottom), the children separated by commas; the whole
 * is preceded by a four-digit checksum and a comma. A child's share of its
 * split is its width (or height) in cells.
 *
 * Pure.
 */

import type { PageId } from "./pageId.js";
import type { LayoutNode } from "./layoutShape.js";

/**
 * The tree of `layout`, each pane named by `idOf(paneNumber)`; undefined
 * when the text is not a layout or names a pane `idOf` does not know.
 */
export function readTmuxLayout(
  layout: string,
  idOf: (pane: number) => PageId | undefined,
): LayoutNode | undefined {
  const body = /^[0-9a-f]{4},(.+)$/u.exec(layout)?.[1];
  if (body === undefined) return undefined;
  let at = 0;
  const number = (): number | undefined => {
    const m = /^[0-9]+/u.exec(body.slice(at));
    if (m === null) return undefined;
    at += m[0].length;
    return Number(m[0]);
  };
  const expect = (char: string): boolean => {
    if (body[at] !== char) return false;
    at += 1;
    return true;
  };
  const cell = ():
    | {
        readonly node: LayoutNode;
        readonly width: number;
        readonly height: number;
      }
    | undefined => {
    const width = number();
    if (width === undefined || !expect("x")) return undefined;
    const height = number();
    if (height === undefined || !expect(",")) return undefined;
    if (number() === undefined || !expect(",")) return undefined;
    if (number() === undefined) return undefined;
    const open = body[at];
    if (open === ",") {
      at += 1;
      const pane = number();
      const id = pane === undefined ? undefined : idOf(pane);
      if (id === undefined) return undefined;
      return { node: { kind: "pane", id, of: "terminal" }, width, height };
    }
    if (open !== "{" && open !== "[") return undefined;
    at += 1;
    const close = open === "{" ? "}" : "]";
    const children: { node: LayoutNode; weight: number }[] = [];
    for (;;) {
      const child = cell();
      if (child === undefined) return undefined;
      children.push({
        node: child.node,
        weight: Math.max(1, open === "{" ? child.width : child.height),
      });
      if (expect(close)) break;
      if (!expect(",")) return undefined;
    }
    const node: LayoutNode =
      children.length === 1
        ? children[0]!.node
        : { kind: "split", axis: open === "{" ? "row" : "column", children };
    return { node, width, height };
  };
  const root = cell();
  return root === undefined || at !== body.length ? undefined : root.node;
}
