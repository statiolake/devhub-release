/**
 * The layout tree of one tab page (`docs/editor.md` "Buffers, windows, tab
 * pages"): windows split into rows and columns, as Vim's frames.
 *
 * A `"row"` lays its children out left to right (`:vsplit` makes one), a
 * `"column"` top to bottom (`:split`). A tree is kept in normal form: a
 * container has two children or more, and none of them is a container of
 * its own kind (that child's children are the parent's own). A child's
 * `size` is a weight along its parent's axis; `layoutRects` shares the
 * parent's extent out in proportion, in whole units.
 *
 * Vim's 'equalalways' is on (Neovim's default): every split and close makes
 * the windows equal again (`equalize`, `CTRL-W =`). Only the resize keys
 * (`CTRL-W + - < > _ |`, `resize`) give a window a size of its own.
 */

import type { WindowId } from "./model";

export type Split = "row" | "column";

export interface LayoutChild {
  readonly node: LayoutNode;
  /** A weight along the parent's axis: positive, any unit. */
  readonly size: number;
}

export type LayoutNode =
  | { readonly kind: "window"; readonly window: WindowId }
  | { readonly kind: Split; readonly children: readonly LayoutChild[] };

/** A rectangle in the page's units (pixels): `layoutRects` gives whole numbers. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where a new window goes beside the one split: `:sp` is above, `:vs` left (no 'splitbelow' / 'splitright'). */
export type Side = "above" | "below" | "left" | "right";

export type Direction = "left" | "down" | "up" | "right";

export function leaf(window: WindowId): LayoutNode {
  return { kind: "window", window };
}

/** The windows in Vim's order (`CTRL-W w`): depth first, top left to bottom right. */
export function windowsOf(node: LayoutNode): WindowId[] {
  return node.kind === "window"
    ? [node.window]
    : node.children.flatMap((c) => windowsOf(c.node));
}

export function hasWindow(node: LayoutNode, window: WindowId): boolean {
  return node.kind === "window"
    ? node.window === window
    : node.children.some((c) => hasWindow(c.node, window));
}

function axisOf(side: Side): Split {
  return side === "above" || side === "below" ? "column" : "row";
}

/**
 * How many windows `node` stacks along `axis`: what `equalize` shares by, so
 * every window gets the same extent (Vim's win_equal).
 */
function depth(node: LayoutNode, axis: Split): number {
  if (node.kind === "window") return 1;
  const counts = node.children.map((c) => depth(c.node, axis));
  return node.kind === axis
    ? counts.reduce((a, b) => a + b, 0)
    : Math.max(...counts);
}

/** `CTRL-W =`: every window the same size, in both directions. */
export function equalize(node: LayoutNode): LayoutNode {
  if (node.kind === "window") return node;
  const axis = node.kind;
  return {
    kind: axis,
    children: node.children.map((c) => ({
      node: equalize(c.node),
      size: depth(c.node, axis),
    })),
  };
}

/** Normal form: no container with one child, none inside one of its own kind. */
export function normalise(node: LayoutNode): LayoutNode {
  if (node.kind === "window") return node;
  const children: LayoutChild[] = [];
  for (const child of node.children) {
    const inner = normalise(child.node);
    if (inner.kind === node.kind) {
      const total = inner.children.reduce((a, c) => a + c.size, 0);
      for (const c of inner.children) {
        children.push({ node: c.node, size: (child.size * c.size) / total });
      }
    } else {
      children.push({ node: inner, size: child.size });
    }
  }
  if (children.length === 1) return children[0].node;
  return { kind: node.kind, children };
}

/** `node` with `window` split: `added` goes on `side` of it. The sizes are equalised. */
export function splitWindow(
  node: LayoutNode,
  window: WindowId,
  added: WindowId,
  side: Side,
): LayoutNode {
  if (!hasWindow(node, window)) {
    throw new Error(`layout: window ${String(window)} is not in this layout`);
  }
  const axis = axisOf(side);
  const first = side === "above" || side === "left";
  const replace = (n: LayoutNode): LayoutNode => {
    if (n.kind === "window") {
      if (n.window !== window) return n;
      const pair = first ? [leaf(added), n] : [n, leaf(added)];
      return { kind: axis, children: pair.map((p) => ({ node: p, size: 1 })) };
    }
    return {
      kind: n.kind,
      children: n.children.map((c) => ({
        node: replace(c.node),
        size: c.size,
      })),
    };
  };
  return equalize(normalise(replace(node)));
}

/** `node` without `window`, or `undefined` when it was the only one. The sizes are equalised. */
export function removeWindow(
  node: LayoutNode,
  window: WindowId,
): LayoutNode | undefined {
  if (!hasWindow(node, window)) {
    throw new Error(`layout: window ${String(window)} is not in this layout`);
  }
  const drop = (n: LayoutNode): LayoutNode | undefined => {
    if (n.kind === "window") return n.window === window ? undefined : n;
    const children = n.children.flatMap((c) => {
      const inner = drop(c.node);
      return inner ? [{ node: inner, size: c.size }] : [];
    });
    return children.length === 0 ? undefined : { kind: n.kind, children };
  };
  const left = drop(node);
  return left && equalize(normalise(left));
}

/**
 * `CTRL-W H J K L`: `window` taken out and put at the very left, bottom, top
 * or right, as tall or as wide as the tab page. The sizes are equalised.
 */
export function moveToEdge(
  node: LayoutNode,
  window: WindowId,
  edge: "left" | "bottom" | "top" | "right",
): LayoutNode {
  const rest = removeWindow(node, window);
  if (!rest) return node;
  const axis: Split = edge === "left" || edge === "right" ? "row" : "column";
  const pair =
    edge === "left" || edge === "top"
      ? [leaf(window), rest]
      : [rest, leaf(window)];
  return equalize(
    normalise({
      kind: axis,
      children: pair.map((p) => ({ node: p, size: 1 })),
    }),
  );
}

/** The container holding `window` directly, and where in it. */
function parentOf(
  node: LayoutNode,
  window: WindowId,
): { parent: Extract<LayoutNode, { kind: Split }>; index: number } | undefined {
  if (node.kind === "window") return undefined;
  const index = node.children.findIndex(
    (c) => c.node.kind === "window" && c.node.window === window,
  );
  if (index >= 0) return { parent: node, index };
  for (const c of node.children) {
    const found = parentOf(c.node, window);
    if (found) return found;
  }
  return undefined;
}

/** `node` with the container `from` replaced by `to`. */
function replaceNode(
  node: LayoutNode,
  from: LayoutNode,
  to: LayoutNode,
): LayoutNode {
  if (node === from) return to;
  if (node.kind === "window") return node;
  return {
    kind: node.kind,
    children: node.children.map((c) => ({
      node: replaceNode(c.node, from, to),
      size: c.size,
    })),
  };
}

/**
 * `CTRL-W x` / `{N}CTRL-W x`: `window` changes places with the next window
 * of its row or column (the Nth with a count; the previous one when it is
 * the last). The sizes stay where they are. `undefined` when that one is
 * not a window but a split (Vim beeps), or there is none.
 */
export function exchange(
  node: LayoutNode,
  window: WindowId,
  count: number | undefined,
): { readonly layout: LayoutNode; readonly other: WindowId } | undefined {
  const found = parentOf(node, window);
  if (!found) return undefined;
  const { parent, index } = found;
  const target =
    count !== undefined
      ? count - 1
      : index + 1 < parent.children.length
        ? index + 1
        : index - 1;
  if (target === index || target < 0 || target >= parent.children.length) {
    return undefined;
  }
  const other = parent.children[target].node;
  if (other.kind !== "window") return undefined;
  const children = parent.children.map((c, i) =>
    i === index
      ? { node: other, size: c.size }
      : i === target
        ? { node: leaf(window), size: c.size }
        : c,
  );
  return {
    layout: replaceNode(node, parent, { kind: parent.kind, children }),
    other: other.window,
  };
}

/**
 * `CTRL-W r` (`downwards`) / `CTRL-W R`: the windows of `window`'s row or
 * column move one place on, `count` times, the last becoming the first. The
 * sizes stay where they are. An error when one of them is split (E443).
 */
export function rotate(
  node: LayoutNode,
  window: WindowId,
  downwards: boolean,
  count: number,
): LayoutNode | { readonly error: string } {
  const found = parentOf(node, window);
  if (!found) return node;
  const { parent } = found;
  if (parent.children.some((c) => c.node.kind !== "window")) {
    return {
      error: "E443: ほかのウインドウが分割されているため回転できません",
    };
  }
  const n = parent.children.length;
  const by = (((downwards ? count : -count) % n) + n) % n;
  const children = parent.children.map((c, i) => ({
    node: parent.children[(i - by + n) % n].node,
    size: c.size,
  }));
  return replaceNode(node, parent, { kind: parent.kind, children });
}

/** Share `extent` out by `weights` in whole units: the parts sum to `extent` exactly. */
function share(extent: number, weights: readonly number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0);
  let before = 0;
  let edge = 0;
  return weights.map((w) => {
    before += w;
    const next = Math.round((extent * before) / total);
    const part = next - edge;
    edge = next;
    return part;
  });
}

/** Every window's rectangle when the layout fills `area`; neighbours share edges, nothing overlaps. */
export function layoutRects(node: LayoutNode, area: Rect): Map<WindowId, Rect> {
  const out = new Map<WindowId, Rect>();
  const place = (n: LayoutNode, r: Rect): void => {
    if (n.kind === "window") {
      out.set(n.window, r);
      return;
    }
    const along = n.kind === "row" ? r.width : r.height;
    const parts = share(
      along,
      n.children.map((c) => c.size),
    );
    let offset = 0;
    n.children.forEach((c, i) => {
      place(
        c.node,
        n.kind === "row"
          ? { x: r.x + offset, y: r.y, width: parts[i], height: r.height }
          : { x: r.x, y: r.y + offset, width: r.width, height: parts[i] },
      );
      offset += parts[i];
    });
  };
  const x = Math.round(area.x);
  const y = Math.round(area.y);
  place(node, {
    x,
    y,
    width: Math.round(area.x + area.width) - x,
    height: Math.round(area.y + area.height) - y,
  });
  return out;
}

/**
 * The window `count` steps in `direction` from `window` (`CTRL-W h j k l`),
 * by the geometry of `rects`: of the windows that touch the edge it leaves
 * by, the one at `at` (an x for `j` `k`, a y for `h` `l`, in the rects'
 * units: Vim takes the cursor's), else the nearest to it. `undefined` at the
 * edge of the tab page (where the page may take the focus to its file tree).
 */
export function neighbour(
  rects: ReadonlyMap<WindowId, Rect>,
  window: WindowId,
  direction: Direction,
  options: { readonly at?: number; readonly count?: number } = {},
): WindowId | undefined {
  let here = rects.get(window);
  if (!here) {
    throw new Error(`layout: window ${String(window)} has no rectangle`);
  }
  const vertical = direction === "up" || direction === "down";
  const at = options.at ?? (vertical ? here.x : here.y);
  let current: WindowId | undefined;
  for (let step = 0; step < Math.max(1, options.count ?? 1); step++) {
    const from: Rect = here;
    const touching = [...rects].filter(([, r]) => {
      switch (direction) {
        case "down":
          return (
            r.y === from.y + from.height &&
            overlaps(r.x, r.width, from.x, from.width)
          );
        case "up":
          return (
            r.y + r.height === from.y &&
            overlaps(r.x, r.width, from.x, from.width)
          );
        case "right":
          return (
            r.x === from.x + from.width &&
            overlaps(r.y, r.height, from.y, from.height)
          );
        case "left":
          return (
            r.x + r.width === from.x &&
            overlaps(r.y, r.height, from.y, from.height)
          );
      }
    });
    if (touching.length === 0) break;
    const distance = ([, r]: [WindowId, Rect]) => {
      const start = vertical ? r.x : r.y;
      const extent = vertical ? r.width : r.height;
      return at < start
        ? start - at
        : at >= start + extent
          ? at - (start + extent) + 1
          : 0;
    };
    touching.sort((a, b) => distance(a) - distance(b));
    current = touching[0][0];
    here = touching[0][1];
  }
  return current;
}

function overlaps(
  a: number,
  aLength: number,
  b: number,
  bLength: number,
): boolean {
  return a < b + bLength && b < a + aLength;
}

/** The smallest extent a node can have along `axis`: `min` for each window it stacks. */
function minimum(node: LayoutNode, axis: Split, min: number): number {
  return depth(node, axis) * min;
}

/**
 * `CTRL-W + - _` (`dimension` height) and `< > |` (width): `window`'s
 * extent set (`to`; `Infinity` for as large as it goes) or changed (`by`),
 * in the units of `area`, taken from (given to) the windows after it first,
 * then those before, none below `min`. The sizes become `area`'s units.
 * The layout unchanged when the window has no neighbour that way.
 */
export function resize(
  node: LayoutNode,
  area: Rect,
  window: WindowId,
  dimension: "height" | "width",
  change: { readonly to: number } | { readonly by: number },
  min = 1,
): LayoutNode {
  const axis: Split = dimension === "height" ? "column" : "row";
  // the nearest container of the axis, and the child of it that holds the window
  const path: LayoutNode[] = [];
  const find = (n: LayoutNode): boolean => {
    path.push(n);
    if (n.kind === "window") {
      if (n.window === window) return true;
    } else if (n.children.some((c) => find(c.node))) {
      return true;
    }
    path.pop();
    return false;
  };
  if (!find(node)) {
    throw new Error(`layout: window ${String(window)} is not in this layout`);
  }
  let at = path.length - 2;
  while (at >= 0 && path[at].kind !== axis) at--;
  if (at < 0) return node;
  const parent = path[at] as Extract<LayoutNode, { kind: Split }>;
  const child = path[at + 1];
  const index = parent.children.findIndex((c) => c.node === child);
  // the parent's children's extents in area units, from the rects of the whole tree
  const whole = layoutRects(node, area);
  const extentOf = (n: LayoutNode): number => {
    const ws = windowsOf(n).map((w) => whole.get(w) as Rect);
    return axis === "column"
      ? Math.max(...ws.map((r) => r.y + r.height)) -
          Math.min(...ws.map((r) => r.y))
      : Math.max(...ws.map((r) => r.x + r.width)) -
          Math.min(...ws.map((r) => r.x));
  };
  const sizes = parent.children.map((c) => extentOf(c.node));
  const mins = parent.children.map((c) => minimum(c.node, axis, min));
  const total = sizes.reduce((a, b) => a + b, 0);
  const othersMin = mins.reduce((a, b) => a + b, 0) - mins[index];
  const wanted = "to" in change ? change.to : sizes[index] + change.by;
  const target = Math.max(
    mins[index],
    Math.min(total - othersMin, Math.round(wanted)),
  );
  let delta = target - sizes[index];
  const next = [...sizes];
  next[index] = target;
  const order = [
    ...next.map((_, i) => i).filter((i) => i > index),
    ...next
      .map((_, i) => i)
      .filter((i) => i < index)
      .reverse(),
  ];
  for (const i of order) {
    if (delta === 0) break;
    const room = delta > 0 ? next[i] - mins[i] : -delta;
    const take = delta > 0 ? Math.min(room, delta) : -room;
    next[i] -= take;
    delta -= take;
  }
  const resized: LayoutNode = {
    kind: parent.kind,
    children: parent.children.map((c, i) => ({ node: c.node, size: next[i] })),
  };
  return replaceNode(node, parent, resized);
}

/**
 * A border between two neighbours in a row or a column: what the pointer
 * drags to resize them (a sash). `path` leads from the root to the
 * container (child indices), `index` is the child before the border; `at`
 * is where the border is along the container's axis, `from` `to` its
 * extent across it, in the rects' units.
 */
export interface Border {
  readonly path: readonly number[];
  readonly index: number;
  /** `"row"`: a vertical border, dragged sideways; `"column"`: a horizontal one. */
  readonly axis: Split;
  readonly at: number;
  readonly from: number;
  readonly to: number;
}

/** The extent of `n` along `axis` in `rects` (its windows' span). */
function spanOf(
  n: LayoutNode,
  rects: ReadonlyMap<WindowId, Rect>,
  axis: Split,
): { start: number; end: number } {
  const ws = windowsOf(n).map((w) => rects.get(w) as Rect);
  return axis === "row"
    ? {
        start: Math.min(...ws.map((r) => r.x)),
        end: Math.max(...ws.map((r) => r.x + r.width)),
      }
    : {
        start: Math.min(...ws.map((r) => r.y)),
        end: Math.max(...ws.map((r) => r.y + r.height)),
      };
}

/** Every border of the layout laid in `area`, outermost first. */
export function borders(node: LayoutNode, area: Rect): Border[] {
  const rects = layoutRects(node, area);
  const out: Border[] = [];
  const across = (axis: Split): Split => (axis === "row" ? "column" : "row");
  const walk = (n: LayoutNode, path: readonly number[]): void => {
    if (n.kind === "window") return;
    const cross = spanOf(n, rects, across(n.kind));
    n.children.forEach((c, i) => {
      if (i < n.children.length - 1) {
        out.push({
          path,
          index: i,
          axis: n.kind,
          at: spanOf(c.node, rects, n.kind).end,
          from: cross.start,
          to: cross.end,
        });
      }
    });
    n.children.forEach((c, i) => {
      walk(c.node, [...path, i]);
    });
  };
  walk(node, []);
  return out;
}

/**
 * `node` with the border after child `index` of the container at `path`
 * moved to `at` (along its axis, in `area`'s units): the two neighbours
 * share their extent anew, none of them below `min` a window it stacks,
 * the others unchanged. The sizes become `area`'s units.
 */
export function moveBorder(
  node: LayoutNode,
  area: Rect,
  path: readonly number[],
  index: number,
  at: number,
  min = 1,
): LayoutNode {
  let parent: LayoutNode = node;
  for (const i of path) {
    if (parent.kind === "window") throw new Error("layout: no such border");
    parent = parent.children[i].node;
  }
  if (parent.kind === "window" || index + 1 >= parent.children.length) {
    throw new Error("layout: no such border");
  }
  const container = parent;
  const rects = layoutRects(node, area);
  const spans = container.children.map((c) =>
    spanOf(c.node, rects, container.kind),
  );
  const a = spans[index];
  const b = spans[index + 1];
  const lowest =
    a.start + minimum(container.children[index].node, container.kind, min);
  const highest =
    b.end - minimum(container.children[index + 1].node, container.kind, min);
  if (lowest > highest) return node;
  const border = Math.round(Math.max(lowest, Math.min(highest, at)));
  const sizes = spans.map((s) => s.end - s.start);
  sizes[index] = border - a.start;
  sizes[index + 1] = b.end - border;
  const moved: LayoutNode = {
    kind: container.kind,
    children: container.children.map((c, i) => ({
      node: c.node,
      size: sizes[i],
    })),
  };
  return replaceNode(node, container, moved);
}
