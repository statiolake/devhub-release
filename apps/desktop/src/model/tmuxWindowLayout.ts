/**
 * A tmux window's layout (`#{window_layout}`): its grammar, and the layout
 * tree node (`layoutTree.ts`) it stands for — how a Workspace's terminal from
 * a build before step 3 (`docs/decisions/layout.md`), a `ws-` session whose
 * windows tmux laid out, keeps its tabs and splits when its panes move into
 * `devhub-pty`.
 *
 * The grammar is tmux's (`layout-custom.c`): a cell is `WxH,X,Y` followed
 * by `,N` (a pane, its id without the `%`), `{…}` (cells left to right) or
 * `[…]` (cells top to bottom), the children separated by commas; the whole
 * is preceded by a four-digit checksum and a comma.
 *
 * Pure.
 */

import type { PageId } from "./pageId.js";
import type { LayoutNode } from "./layoutShape.js";

/** A pane, window or session id as tmux writes it, without its sigil. */
export type TmuxId = number;

/** One node of a window's layout: a pane, or a row or column of nodes. */
export type TmuxLayoutNode =
  | {
      readonly kind: "pane";
      readonly pane: TmuxId;
      readonly width: number;
      readonly height: number;
      readonly x: number;
      readonly y: number;
    }
  | {
      /** `{…}`: side by side. `[…]`: one above the other. */
      readonly kind: "row" | "column";
      readonly width: number;
      readonly height: number;
      readonly x: number;
      readonly y: number;
      readonly children: readonly TmuxLayoutNode[];
    };

/** `text`, a layout as `window_layout` writes it, taken apart; throws where it is not one. */
export function parseLayout(text: string): TmuxLayoutNode {
  const comma = text.indexOf(",");
  if (comma < 0) throw new Error(`not a layout: ${text}`);
  let i = comma + 1;
  const number = (): number => {
    const start = i;
    while (
      i < text.length &&
      text.charCodeAt(i) >= 0x30 &&
      text.charCodeAt(i) <= 0x39
    )
      i++;
    if (i === start) throw new Error(`bad layout at ${String(i)}: ${text}`);
    return Number(text.slice(start, i));
  };
  const expect = (c: string): void => {
    if (text[i] !== c)
      throw new Error(`expected '${c}' at ${String(i)}: ${text}`);
    i++;
  };
  const node = (): TmuxLayoutNode => {
    const width = number();
    expect("x");
    const height = number();
    expect(",");
    const x = number();
    expect(",");
    const y = number();
    const open = text[i];
    if (open === "{" || open === "[") {
      i++;
      const children: TmuxLayoutNode[] = [node()];
      while (text[i] === ",") {
        i++;
        children.push(node());
      }
      expect(open === "{" ? "}" : "]");
      return {
        kind: open === "{" ? "row" : "column",
        width,
        height,
        x,
        y,
        children,
      };
    }
    expect(",");
    return { kind: "pane", pane: number(), width, height, x, y };
  };
  const root = node();
  if (i !== text.length) throw new Error(`trailing text in layout: ${text}`);
  return root;
}

/**
 * The tree of `layout`, each pane named by `idOf(paneNumber)`; undefined
 * when the text is not a layout or names a pane `idOf` does not know. A
 * child's share of its split is its width (or height) in cells.
 */
export function readTmuxLayout(
  layout: string,
  idOf: (pane: TmuxId) => PageId | undefined,
): LayoutNode | undefined {
  const node = (of: TmuxLayoutNode): LayoutNode | undefined => {
    if (of.kind === "pane") {
      const id = idOf(of.pane);
      return id === undefined
        ? undefined
        : { kind: "pane", id, of: "terminal" };
    }
    const children: { node: LayoutNode; weight: number }[] = [];
    for (const each of of.children) {
      const child = node(each);
      if (child === undefined) return undefined;
      const cells = of.kind === "row" ? each.width : each.height;
      children.push({ node: child, weight: Math.max(1, cells) });
    }
    return children.length === 1
      ? children[0]!.node
      : { kind: "split", axis: of.kind, children };
  };
  let read: TmuxLayoutNode;
  try {
    read = parseLayout(layout);
  } catch {
    return undefined;
  }
  return node(read);
}
