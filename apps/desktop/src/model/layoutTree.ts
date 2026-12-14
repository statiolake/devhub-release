/**
 * A Workspace's layout, DevHub's own (`docs/decisions/layout.md`, record 1):
 * its tabs, the panes in each, and what is in each pane — a _resident_,
 * named by its id (`r` and eight letters or digits; a terminal resident's
 * PTY has the same id). Pure: every operation answers a new layout or says
 * why not, and nothing here knows what a resident runs, how it is drawn or
 * what holds its process.
 *
 * A tab's panes are a tree of splits. A `row` split puts its children side
 * by side, left to right; a `column` split stacks them, top to bottom. Each
 * child has a weight: its share of the split is its weight over the sum of
 * its siblings'. A split has two children or more (one left alone takes its
 * parent's place), and no child of a split is a split of the same axis (it
 * is flattened into its parent): so a layout has one spelling, and `pane
 * list` reads the same tree a page draws.
 *
 * Where the panes are in cells (`place`) is worked out from the weights
 * over the area the page last measured for the Workspace's terminal (its
 * `LayoutArea`), so `pane list`, `pane resize 40` and `pane go left` answer
 * in the cells the person sees.
 */

/** Which way a pane is from another, or which edge a pane goes to. */
export type LayoutDirection = "left" | "right" | "up" | "down";

export type LayoutNode =
  | { readonly kind: "resident"; readonly id: string }
  | {
      readonly kind: "split";
      readonly axis: "row" | "column";
      readonly children: readonly LayoutChild[];
    };

export interface LayoutChild {
  readonly node: LayoutNode;
  /** Its share of the split, over the sum of its siblings' (> 0). */
  readonly weight: number;
}

export interface LayoutTab {
  readonly root: LayoutNode;
  /** The pane with the keyboard in this tab. */
  readonly focused: string;
  /** The pane that fills the tab for now (`pane zoom`), if one does. */
  readonly zoomed?: string;
}

export interface WorkspaceLayout {
  /** In the order they are shown; never empty (no tabs is no layout). */
  readonly tabs: readonly LayoutTab[];
  /** The tab on screen, by index. */
  readonly active: number;
}

/** The terminal area of a Workspace, in cells, as its page last measured it. */
export interface LayoutArea {
  readonly cols: number;
  readonly rows: number;
}

/** Until a page has measured one: what a terminal's area is taken to be. */
export const DEFAULT_AREA: LayoutArea = { cols: 160, rows: 48 };

/** Where a pane is, in cells of its tab, as if nothing were zoomed. */
export interface PanePlace {
  readonly id: string;
  /** Its tab, by index. */
  readonly tab: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** An operation that cannot be done, in words for the person. */
export class LayoutRefusal extends Error {}

function refuse(text: string): never {
  throw new LayoutRefusal(text);
}

/** A layout of one tab holding one resident. */
export function single(id: string): WorkspaceLayout {
  return { tabs: [{ root: leaf(id), focused: id }], active: 0 };
}

function leaf(id: string): LayoutNode {
  return { kind: "resident", id };
}

/** Every resident of a node, left to right, top to bottom. */
export function residentsOf(node: LayoutNode): readonly string[] {
  return node.kind === "resident"
    ? [node.id]
    : node.children.flatMap((child) => residentsOf(child.node));
}

/** Every resident of the layout, with its tab's index. */
export function residents(
  layout: WorkspaceLayout,
): readonly { readonly id: string; readonly tab: number }[] {
  return layout.tabs.flatMap((tab, index) =>
    residentsOf(tab.root).map((id) => ({ id, tab: index })),
  );
}

/** The tab a resident is in, by index; undefined when it is in none. */
export function tabOf(layout: WorkspaceLayout, id: string): number | undefined {
  const index = layout.tabs.findIndex((tab) =>
    residentsOf(tab.root).includes(id),
  );
  return index < 0 ? undefined : index;
}

function mustTab(layout: WorkspaceLayout, id: string): number {
  const tab = tabOf(layout, id);
  if (tab === undefined) refuse(`there is no pane ${id}`);
  return tab;
}

/** Splits flattened and single children lifted: the one spelling of a node. */
function normal(node: LayoutNode): LayoutNode {
  if (node.kind === "resident") return node;
  const children: LayoutChild[] = [];
  for (const child of node.children) {
    const inner = normal(child.node);
    if (inner.kind === "split" && inner.axis === node.axis) {
      const total = sum(inner.children);
      for (const grand of inner.children)
        children.push({
          node: grand.node,
          weight: (child.weight * grand.weight) / total,
        });
    } else children.push({ node: inner, weight: child.weight });
  }
  if (children.length === 1) return children[0]!.node;
  return { kind: "split", axis: node.axis, children };
}

function sum(children: readonly LayoutChild[]): number {
  return children.reduce((total, child) => total + child.weight, 0);
}

function withTab(
  layout: WorkspaceLayout,
  index: number,
  tab: LayoutTab,
): WorkspaceLayout {
  return {
    ...layout,
    tabs: layout.tabs.map((one, i) => (i === index ? tab : one)),
  };
}

function axisOf(direction: LayoutDirection): "row" | "column" {
  return direction === "left" || direction === "right" ? "row" : "column";
}

function before(direction: LayoutDirection): boolean {
  return direction === "left" || direction === "up";
}

/**
 * A new resident beside `of`, in `direction` of it, taking `share` (0–1) of
 * the space `of` had (half when absent). Focused when `focus`.
 */
export function split(
  layout: WorkspaceLayout,
  of: string,
  direction: LayoutDirection,
  id: string,
  options: { readonly share?: number; readonly focus: boolean },
): WorkspaceLayout {
  if (tabOf(layout, id) !== undefined) refuse(`a pane ${id} is there already`);
  const index = mustTab(layout, of);
  const tab = layout.tabs[index]!;
  const share = Math.min(0.95, Math.max(0.05, options.share ?? 0.5));
  const axis = axisOf(direction);
  const placed = (node: LayoutNode): LayoutNode => {
    if (node.kind === "resident") {
      if (node.id !== of) return node;
      const pair: LayoutChild[] = [
        { node, weight: 1 - share },
        { node: leaf(id), weight: share },
      ];
      return {
        kind: "split",
        axis,
        children: before(direction) ? pair.reverse() : pair,
      };
    }
    if (node.axis === axis) {
      const at = node.children.findIndex(
        (child) => child.node.kind === "resident" && child.node.id === of,
      );
      if (at >= 0) {
        const old = node.children[at]!;
        const kept = { node: old.node, weight: old.weight * (1 - share) };
        const added = { node: leaf(id), weight: old.weight * share };
        const children = [...node.children];
        children.splice(
          at,
          1,
          ...(before(direction) ? [added, kept] : [kept, added]),
        );
        return { ...node, children };
      }
    }
    return {
      ...node,
      children: node.children.map((child) => ({
        ...child,
        node: placed(child.node),
      })),
    };
  };
  const root = normal(placed(tab.root));
  const next: LayoutTab = {
    root,
    focused: options.focus ? id : tab.focused,
  };
  return withTab(layout, index, next);
}

/** A new tab holding one resident, after the last; shown when `focus`. */
export function newTab(
  layout: WorkspaceLayout,
  id: string,
  focus: boolean,
): WorkspaceLayout {
  if (tabOf(layout, id) !== undefined) refuse(`a pane ${id} is there already`);
  const tabs = [...layout.tabs, { root: leaf(id), focused: id }];
  return { tabs, active: focus ? tabs.length - 1 : layout.active };
}

/**
 * Take a resident out. Its tab goes with its last pane; the keyboard goes
 * to the pane that took its place. Undefined: nothing is left.
 */
export function remove(
  layout: WorkspaceLayout,
  id: string,
): WorkspaceLayout | undefined {
  const index = tabOf(layout, id);
  if (index === undefined) return layout;
  const tab = layout.tabs[index]!;
  const taken = (node: LayoutNode): LayoutNode | undefined => {
    if (node.kind === "resident") return node.id === id ? undefined : node;
    const children = node.children.flatMap((child) => {
      const kept = taken(child.node);
      return kept === undefined ? [] : [{ ...child, node: kept }];
    });
    if (children.length === 0) return undefined;
    return { ...node, children };
  };
  const root = taken(tab.root);
  if (root === undefined) {
    const tabs = layout.tabs.filter((_, i) => i !== index);
    if (tabs.length === 0) return undefined;
    const active =
      layout.active > index
        ? layout.active - 1
        : Math.min(layout.active, tabs.length - 1);
    return { tabs, active };
  }
  const normalized = normal(root);
  const left = residentsOf(normalized);
  const order = residentsOf(tab.root);
  // The keyboard to the pane next to it in reading order: the one before,
  // else the one after.
  const at = order.indexOf(id);
  const heir =
    order
      .slice(0, at)
      .reverse()
      .find((one) => left.includes(one)) ?? left[0]!;
  return withTab(layout, index, {
    root: normalized,
    focused: tab.focused === id ? heir : tab.focused,
    ...(tab.zoomed === undefined || tab.zoomed === id
      ? {}
      : { zoomed: tab.zoomed }),
  });
}

/** Show a tab: by index, or the next or previous one (round). */
export function selectTab(
  layout: WorkspaceLayout,
  tab: number | "next" | "prev",
): WorkspaceLayout {
  const count = layout.tabs.length;
  const active =
    tab === "next"
      ? (layout.active + 1) % count
      : tab === "prev"
        ? (layout.active + count - 1) % count
        : tab;
  if (active < 0 || active >= count)
    refuse(`there is no tab ${String(active + 1)}`);
  return { ...layout, active };
}

/** Move the tab on screen to index `to`. */
export function moveTab(layout: WorkspaceLayout, to: number): WorkspaceLayout {
  if (to < 0 || to >= layout.tabs.length)
    refuse(
      `there is no place ${String(to + 1)}: there are ${String(layout.tabs.length)} tabs`,
    );
  const tabs = [...layout.tabs];
  const [moved] = tabs.splice(layout.active, 1);
  tabs.splice(to, 0, moved!);
  return { tabs, active: to };
}

/** Show the resident's tab and give it the keyboard; a zoom on another ends. */
export function focus(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  const zoomed = tab.zoomed === id ? { zoomed: id } : {};
  return {
    ...withTab(layout, index, { root: tab.root, focused: id, ...zoomed }),
    active: index,
  };
}

/** Fill the tab with the resident, or put it back. */
export function zoom(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  if (tab.zoomed === id)
    return withTab(layout, index, { root: tab.root, focused: tab.focused });
  if (tab.root.kind === "resident")
    refuse("the pane is alone in its tab: it fills it already");
  return withTab(layout, index, { root: tab.root, focused: id, zoomed: id });
}

/** Every pane of the tab on screen at the same share of its split. */
export function equalize(layout: WorkspaceLayout): WorkspaceLayout {
  const even = (node: LayoutNode): LayoutNode =>
    node.kind === "resident"
      ? node
      : {
          ...node,
          children: node.children.map((child) => ({
            node: even(child.node),
            weight: 1,
          })),
        };
  const tab = layout.tabs[layout.active]!;
  return withTab(layout, layout.active, { ...tab, root: even(tab.root) });
}

/**
 * A border dragged: the split at `path` in tab `tab` (its children's
 * indices from the tab's root) shared out as `weights`, one per child —
 * the shares the page drew while the pointer moved.
 */
export function divide(
  layout: WorkspaceLayout,
  tab: number,
  path: readonly number[],
  weights: readonly number[],
): WorkspaceLayout {
  const at = layout.tabs[tab];
  if (at === undefined) refuse(`there is no tab ${String(tab + 1)}`);
  const weigh = (node: LayoutNode, rest: readonly number[]): LayoutNode => {
    if (node.kind === "resident")
      refuse("the layout changed while the border was dragged");
    if (rest.length === 0) {
      if (
        weights.length !== node.children.length ||
        !weights.every((w) => Number.isFinite(w) && w > 0)
      )
        refuse("the layout changed while the border was dragged");
      return {
        ...node,
        children: node.children.map((child, i) => ({
          node: child.node,
          weight: weights[i]!,
        })),
      };
    }
    const [first, ...more] = rest;
    const child = node.children[first!];
    if (child === undefined)
      refuse("the layout changed while the border was dragged");
    return {
      ...node,
      children: node.children.map((one, i) =>
        i === first ? { ...one, node: weigh(child.node, more) } : one,
      ),
    };
  };
  return withTab(layout, tab, { ...at, root: weigh(at.root, path) });
}

/** Where each pane of every tab is, in cells of `area`, unzoomed. */
export function place(
  layout: WorkspaceLayout,
  area: LayoutArea,
): readonly PanePlace[] {
  return layout.tabs.flatMap((tab, index) =>
    placeNode(tab.root, index, 0, 0, area.cols, area.rows),
  );
}

/** Integer extents for weights over `total` cells, each at least one. */
export function extents(weights: readonly number[], total: number): number[] {
  const whole = weights.reduce((a, b) => a + b, 0);
  const out: number[] = [];
  let used = 0;
  let acc = 0;
  for (const [i, weight] of weights.entries()) {
    acc += weight;
    const end =
      i === weights.length - 1 ? total : Math.round((acc / whole) * total);
    const size = Math.max(1, end - used);
    out.push(size);
    used += size;
  }
  return out;
}

function placeNode(
  node: LayoutNode,
  tab: number,
  left: number,
  top: number,
  width: number,
  height: number,
): PanePlace[] {
  if (node.kind === "resident")
    return [{ id: node.id, tab, left, top, width, height }];
  const row = node.axis === "row";
  const sizes = extents(
    node.children.map((child) => child.weight),
    row ? width : height,
  );
  let offset = 0;
  return node.children.flatMap((child, i) => {
    const size = sizes[i]!;
    const placed = row
      ? placeNode(child.node, tab, left + offset, top, size, height)
      : placeNode(child.node, tab, left, top + offset, width, size);
    offset += size;
    return placed;
  });
}

/** The pane beside the focused one of the tab on screen, in `direction`. */
export function neighbour(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): string | undefined {
  const tab = layout.tabs[layout.active]!;
  const places = place(layout, area).filter((one) => one.tab === layout.active);
  const from = places.find((one) => one.id === tab.focused);
  if (from === undefined) return undefined;
  const across = axisOf(direction) === "row";
  // The line through the middle of the focused pane, across the way it goes.
  const middle = across
    ? from.top + from.height / 2
    : from.left + from.width / 2;
  const candidates = places.filter((one) => {
    if (one.id === from.id) return false;
    switch (direction) {
      case "left":
        return one.left + one.width === from.left;
      case "right":
        return one.left === from.left + from.width;
      case "up":
        return one.top + one.height === from.top;
      case "down":
        return one.top === from.top + from.height;
    }
  });
  const covering = candidates.find((one) =>
    across
      ? one.top <= middle && middle < one.top + one.height
      : one.left <= middle && middle < one.left + one.width,
  );
  return (covering ?? candidates[0])?.id;
}

/** Give the keyboard to the pane beside the focused one. */
export function go(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): WorkspaceLayout {
  const tab = layout.tabs[layout.active]!;
  if (tab.zoomed !== undefined)
    refuse("the tab is zoomed: no pane is beside the one on screen");
  const next = neighbour(layout, direction, area);
  if (next === undefined) refuse(`no pane is ${direction} of the focused one`);
  return withTab(layout, layout.active, { ...tab, focused: next });
}

/**
 * Move a resident: to a whole edge of its tab, to a tab of its own, or
 * into another tab (beside that tab's focused pane, on its right).
 */
export function move(
  layout: WorkspaceLayout,
  id: string,
  to: LayoutDirection | "new-tab" | { readonly tab: number },
): WorkspaceLayout {
  const index = mustTab(layout, id);
  const alone = layout.tabs[index]!.root.kind === "resident";
  if (to === "new-tab") {
    if (alone) refuse("the pane is alone in its tab already");
    return newTab(remove(layout, id)!, id, false);
  }
  if (typeof to === "object") {
    if (to.tab === index)
      refuse(`the pane is in tab ${String(to.tab + 1)} already`);
    const target = layout.tabs[to.tab];
    if (target === undefined) refuse(`there is no tab ${String(to.tab + 1)}`);
    const anchor = target.focused;
    const without = remove(layout, id)!;
    return split(without, anchor, "right", id, { focus: false });
  }
  if (alone) refuse("the pane is alone in its tab: it has no edge to go to");
  // Not alone: its tab stays, at the same index.
  const without = remove(layout, id)!;
  const tab = without.tabs[index]!;
  const edge: LayoutChild[] = [
    { node: tab.root, weight: 1 },
    { node: leaf(id), weight: 1 / residentsOf(tab.root).length },
  ];
  const root = normal({
    kind: "split",
    axis: axisOf(to),
    children: before(to) ? edge.reverse() : edge,
  });
  const focused = layout.tabs[index]!.focused;
  return withTab(without, index, {
    root,
    focused: residentsOf(root).includes(focused) ? focused : tab.focused,
  });
}

/**
 * Size a resident, in cells of `area`: its width is set on the nearest
 * split that lays it out side by side, its height on the nearest that
 * stacks it. Its siblings in that split give or take the difference, in
 * their shares.
 */
export function resize(
  layout: WorkspaceLayout,
  id: string,
  size: { readonly width?: number; readonly height?: number },
  area: LayoutArea,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  let root = layout.tabs[index]!.root;
  for (const [axis, cells] of [
    ["row", size.width],
    ["column", size.height],
  ] as const) {
    if (cells === undefined) continue;
    const total = axis === "row" ? area.cols : area.rows;
    const sized = sizeIn(root, id, axis, cells, total);
    if (sized === undefined)
      refuse(
        `the pane has no neighbour ${axis === "row" ? "left or right" : "above or below"} to give or take its ${axis === "row" ? "width" : "height"}`,
      );
    root = sized;
  }
  return withTab(layout, index, { ...layout.tabs[index]!, root });
}

/**
 * `node` with `id`'s nearest `axis` split ancestor weighted so the child
 * holding `id` is `cells` of the split's `extent`. Undefined: no such split.
 */
function sizeIn(
  node: LayoutNode,
  id: string,
  axis: "row" | "column",
  cells: number,
  extent: number,
): LayoutNode | undefined {
  if (node.kind === "resident") return undefined;
  const sizes = extents(
    node.children.map((child) => child.weight),
    extent,
  );
  const at = node.children.findIndex((child) =>
    residentsOf(child.node).includes(id),
  );
  if (at < 0) return undefined;
  const child = node.children[at]!;
  // Deeper first: the nearest split of that axis is the one sized.
  const own = node.axis === axis ? sizes[at]! : extent;
  const inner = sizeIn(child.node, id, axis, cells, own);
  if (inner !== undefined)
    return {
      ...node,
      children: node.children.map((one, i) =>
        i === at ? { ...one, node: inner } : one,
      ),
    };
  if (node.axis !== axis) return undefined;
  const others = node.children.length - 1;
  const target = Math.min(extent - others, Math.max(1, cells));
  const whole = sum(node.children);
  const restWeight = whole - child.weight;
  const weight = (target / extent) * whole;
  const scale = (whole - weight) / restWeight;
  return {
    ...node,
    children: node.children.map((one, i) =>
      i === at ? { ...one, weight } : { ...one, weight: one.weight * scale },
    ),
  };
}

/** A layout read back from storage, checked: undefined when it is not one. */
export function readLayout(value: unknown): WorkspaceLayout | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (!Array.isArray(v["tabs"]) || v["tabs"].length === 0) return undefined;
  const tabs: LayoutTab[] = [];
  const seen = new Set<string>();
  for (const raw of v["tabs"] as unknown[]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const t = raw as Record<string, unknown>;
    const root = readNode(t["root"], seen);
    if (root === undefined) return undefined;
    const ids = residentsOf(root);
    const focused =
      typeof t["focused"] === "string" && ids.includes(t["focused"])
        ? t["focused"]
        : ids[0]!;
    const zoomed =
      typeof t["zoomed"] === "string" && ids.includes(t["zoomed"])
        ? { zoomed: t["zoomed"] }
        : {};
    tabs.push({ root: normal(root), focused, ...zoomed });
  }
  const active =
    typeof v["active"] === "number" &&
    Number.isInteger(v["active"]) &&
    v["active"] >= 0 &&
    v["active"] < tabs.length
      ? v["active"]
      : 0;
  return { tabs, active };
}

function readNode(value: unknown, seen: Set<string>): LayoutNode | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (v["kind"] === "resident") {
    if (typeof v["id"] !== "string" || seen.has(v["id"])) return undefined;
    seen.add(v["id"]);
    return { kind: "resident", id: v["id"] };
  }
  if (v["kind"] !== "split" || (v["axis"] !== "row" && v["axis"] !== "column"))
    return undefined;
  if (!Array.isArray(v["children"]) || v["children"].length < 1)
    return undefined;
  const children: LayoutChild[] = [];
  for (const raw of v["children"] as unknown[]) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const c = raw as Record<string, unknown>;
    const node = readNode(c["node"], seen);
    const weight = c["weight"];
    if (
      node === undefined ||
      typeof weight !== "number" ||
      !Number.isFinite(weight) ||
      weight <= 0
    )
      return undefined;
    children.push({ node, weight });
  }
  return { kind: "split", axis: v["axis"], children };
}
