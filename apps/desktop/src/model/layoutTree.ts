/**
 * What may be done to a Workspace's layout (`layoutShape.ts`, `docs/panes.md`).
 * Pure: every operation answers a new layout or says why not. A page is an id
 * here: what one is, and what follows from it, is `workspacePages.ts`'s.
 *
 * A split has two children or more (one left alone takes its parent's place),
 * and no child of a split is a split of the same axis (it is flattened into its
 * parent): so a layout has one spelling, and `pane list` reads the same tree a
 * page draws.
 */

import { clamp } from "./clamp.js";
import { moved } from "./moved.js";
import { ringPlace } from "./ringPlace.js";
import {
  type PageId,
  type PaneId,
  type SplitId,
  type TabId,
  mintId,
} from "./ids.js";
import {
  axisOf,
  cellAlong,
  DIRECTION_WORDS,
  layOut,
  type LayoutArea,
  type LayoutDirection,
  neighbour,
  type PaneSize,
  splitCells,
} from "./layoutPlaces.js";
import { highestGiven } from "./layoutRenderings.js";
import {
  fixedAlong,
  type LayoutChild,
  type LayoutNode,
  type NewPane,
  type LayoutTab,
  allPanes,
  paneShown,
  normal,
  type PaneFixed,
  paneIdsOf,
  type PaneNode,
  panesShowing,
  type SplitAxis,
  type SplitNode,
  switched,
  type SwitchWord,
  tabWith,
  type WorkspaceLayout,
  flowsInto,
  sizeAlong,
  tabOnScreen,
  isPane,
  placeOfTab,
} from "./layoutShape.js";
import {
  asChildren,
  cameIn,
  coming,
  evened,
  panesAlong,
  sized,
  wentOut,
  withFixed,
  withNodes,
  withReplaced,
} from "./layoutShares.js";
import { Refusal } from "./refusal.js";

const LAYOUT_MOVED_ON = "境界をドラッグしている間にレイアウトが変わりました。";

const PINNED_TAB = "このタブは固定されているため、";

export class LayoutRefusal extends Refusal {}

/**
 * A locked tab's refusal. A key the person pressed is answered by the
 * tab's lock mark instead of these words; where the command was typed
 * (a `:` line, the CLI) the words are the answer.
 */
export class LockedRefusal extends LayoutRefusal {}

/**
 * There is nothing there for it: no pane that way, no other pane in the tab. A
 * key the person pressed is answered by the pane's own edge instead of these
 * words.
 */
export class NothingThereRefusal extends LayoutRefusal {}

function nothingThere(text: string): never {
  throw new NothingThereRefusal(text);
}

function refuse(text: string): never {
  throw new LayoutRefusal(text);
}

// --- what a node says may not change ---------------------------------------
//
// Two facts, each said once on a node and asked here by every operation:
// a tab that is `locked`, and a split whose two panes are `bound`.

export type LayoutAct =
  | "add"
  | "close"
  | "arrange"
  | "detach"
  | "switch"
  | "tab-move";

const LOCKED: Readonly<Record<LayoutAct, string>> = {
  add: `${PINNED_TAB}ペーンを加えられません。`,
  close: `${PINNED_TAB}ペーンを閉じられません。`,
  arrange: `${PINNED_TAB}ペーンを並べ替えられません。`,
  detach: `${PINNED_TAB}ページを別のペーンに切り離せません。`,
  switch: `${PINNED_TAB}ペーンに映すものを替えられません。`,
  "tab-move": "固定されたタブの位置は変えられません。",
};

/**
 * Refuse `act` on a pane of a locked tab. A pane asked for on another's behalf
 * is made in an ordinary tab instead (`landingPane`).
 */
export function allowed(
  layout: WorkspaceLayout | undefined,
  act: LayoutAct,
  paneIds: readonly PaneId[] = [],
): void {
  if (layout === undefined) return;
  if (paneIds.some((id) => lockedAt(layout, id)))
    throw new LockedRefusal(LOCKED[act]);
}

/**
 * Where a pane asked for beside `id` is really made: beside `id`, unless
 * its tab is locked — then beside the pane with the keys in the nearest
 * ordinary tab (the later of two as near), and undefined when there is
 * none: a tab of its own.
 */
export function landingPane(
  layout: WorkspaceLayout,
  id: PaneId,
): PaneId | undefined {
  const of = tabWith(layout, id);
  if (of === undefined || of.locked !== true) return id;
  const from = placeOfTab(layout, of.id);
  return layout.tabs
    .map((tab, index) => ({ tab, index }))
    .filter((one) => one.tab.locked !== true)
    .sort(
      (a, b) =>
        Math.abs(a.index - from) - Math.abs(b.index - from) ||
        b.index - a.index,
    )[0]?.tab.focusedId;
}

export const lockedTab = (
  layout: WorkspaceLayout | undefined,
): LayoutTab | undefined => layout?.tabs.find((tab) => tab.locked === true);

/** `layout` with a locked tab before its others, of two panes side by side. */
export function withLockedTab(
  layout: WorkspaceLayout | undefined,
  [left, right]: readonly [NewPane, NewPane],
  name: string,
): WorkspaceLayout {
  const tab: LayoutTab = {
    id: mintId(),
    root: {
      kind: "split",
      id: mintId(),
      axis: "row",
      children: [
        { node: leaf(left), weight: 3 },
        { node: leaf(right), weight: 2 },
      ],
    },
    name,
    focusedId: right.id,
    locked: true,
  };
  return layout === undefined
    ? { tabs: [tab], activeId: tab.id }
    : { ...layout, tabs: [tab, ...layout.tabs] };
}

/** Undefined when that was all of it. */
export function withoutLocked(
  layout: WorkspaceLayout,
): WorkspaceLayout | undefined {
  const locked = lockedTab(layout);
  return locked === undefined ? layout : withoutTab(layout, locked.id);
}

/**
 * The tab that took its place is on screen, if it was. Undefined: it was the
 * only one.
 */
function withoutTab(
  layout: WorkspaceLayout,
  id: TabId,
): WorkspaceLayout | undefined {
  const at = placeOfTab(layout, id);
  const tabs = layout.tabs.filter((tab) => tab.id !== id);
  const heir = tabs[Math.min(at, tabs.length - 1)];
  if (heir === undefined) return undefined;
  return { tabs, activeId: layout.activeId === id ? heir.id : layout.activeId };
}

export const lockedAt = (layout: WorkspaceLayout, id: PaneId): boolean =>
  tabWith(layout, id)?.locked === true;

/** The node an operation on pane `id` acts on: its bound pair, else itself. */
function unitNode(root: LayoutNode, id: PaneId): LayoutNode | undefined {
  if (root.kind === "pane") return root.id === id ? root : undefined;
  if (root.bound === true && root.children.some((c) => isPane(c.node, id)))
    return root;
  for (const child of root.children) {
    const found = unitNode(child.node, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The two panes of its bound pair, in their order, else itself. */
export function unitOf(layout: WorkspaceLayout, id: PaneId): readonly PaneId[] {
  for (const tab of layout.tabs) {
    const unit = unitNode(tab.root, id);
    if (unit !== undefined) return paneIdsOf(unit);
  }
  return [id];
}

function parentOf(
  node: LayoutNode,
  target: LayoutNode,
): Extract<LayoutNode, { readonly kind: "split" }> | undefined {
  if (node.kind === "pane") return undefined;
  if (node.children.some((c) => c.node === target)) return node;
  for (const child of node.children) {
    const found = parentOf(child.node, target);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function single(pane: NewPane): WorkspaceLayout {
  const tab = { id: mintId<TabId>(), root: leaf(pane), focusedId: pane.id };
  return { tabs: [tab], activeId: tab.id };
}

function leaf({ id, pageId }: NewPane): PaneNode {
  return { kind: "pane", id, pageId, coveredIds: [] };
}

/**
 * A new pane in a tab of its own: the layout's last, or the whole layout when
 * there is none yet. With `at`, one on screen stands there, from 0: a page
 * opened again where it was, or as near as the tabs there are now let it.
 */
export function putInNewTab(
  layout: WorkspaceLayout | undefined,
  pane: NewPane,
  focus: boolean,
  at?: number,
): WorkspaceLayout {
  if (layout === undefined) return single(pane);
  const next = newTab(layout, pane, focus);
  if (at === undefined || !focus) return next;
  const to = Math.min(at, next.tabs.length - 1);
  return maySitAt(next, to) ? moveTab(next, { kind: "place", at: to }) : next;
}

export function maySitAt(layout: WorkspaceLayout, to: number): boolean {
  const there = layout.tabs[to];
  return there !== undefined && there.locked !== true;
}

export type PanePlace =
  | { readonly kind: "tab"; readonly focus: boolean; readonly at?: number }
  /**
   * Beside a pane, at a size of the Workspace's area; or, that pane's tab
   * locked, where `landingPane` says.
   */
  | {
      readonly kind: "beside";
      readonly paneId: PaneId;
      readonly direction: LayoutDirection;
      readonly size?: PaneSize;
      readonly area: LayoutArea;
      readonly bound?: true;
      readonly focus: boolean;
    }
  /** Over what a pane shows (`cover`). */
  | { readonly kind: "over"; readonly paneId: PaneId };

/** `workspace`: its name, where it is known. */
export function nothingLaidOut(workspace = "ワークスペース"): never {
  const nothing = `${workspace} には何も並んでいません。`;
  throw new NothingThereRefusal(
    `${nothing}'pane tab new' でターミナルを始めてください。`,
    `${nothing}先にターミナルを始めてください。`,
  );
}

function cellsOfPane(layout: WorkspaceLayout, area: LayoutArea, id: PaneId) {
  return layOut(layout, area).find((one) => one.id === id);
}

/** Where a page is put over another, no pane is made: `pane` is for the others. */
export function laidAt(
  layout: WorkspaceLayout | undefined,
  pane: NewPane,
  place: PanePlace,
): WorkspaceLayout {
  if (place.kind === "tab")
    return putInNewTab(layout, pane, place.focus, place.at);
  if (layout === undefined) nothingLaidOut();
  if (place.kind === "over") return cover(layout, place.paneId, pane.pageId);
  const { direction, size, area, focus } = place;
  // A locked tab takes no pane: the size asked is of the pane it goes
  // beside instead (none, when it is a tab of its own).
  const beside = landingPane(layout, place.paneId) ?? place.paneId;
  const from = cellsOfPane(layout, area, beside);
  if (from === undefined) noPane(place.paneId);
  const extent = from[sizeAlong(axisOf(direction))];
  return split(layout, place.paneId, direction, pane, {
    ...(size === undefined
      ? {}
      : {
          share:
            size.kind === "percent" ? size.percent / 100 : size.cells / extent,
        }),
    focus,
    area,
    ...(place.bound === true ? { bound: true } : {}),
  });
}

export function noPane(id: PaneId): never {
  throw new Refusal(
    `ペーン ${id} はありません。`,
    "そのペーンはもうありません。",
  );
}

function noTab(): never {
  refuse("そのタブはもうありません。");
}

/** Of the panes that show a page, the one given it last draws it. */
const givenIn = (
  layout: WorkspaceLayout,
  pageId: PageId,
): Pick<PaneNode, "given"> =>
  panesShowing(layout, pageId).length === 0
    ? {}
    : { given: highestGiven(layout) + 1 };

function newLeaf(layout: WorkspaceLayout, pane: NewPane): PaneNode {
  if (tabWith(layout, pane.id) !== undefined)
    throw new Error(`DevHub bug: pane ${pane.id} is laid out already`);
  return { ...leaf(pane), ...givenIn(layout, pane.pageId) };
}

/** Itself or further in; -1: none. */
function childHolding(
  node: Extract<LayoutNode, { kind: "split" }>,
  id: PaneId,
): number {
  return node.children.findIndex((child) => paneIdsOf(child.node).includes(id));
}

function nodeOf(layout: WorkspaceLayout, id: PaneId): PaneNode {
  return paneShown(layout, id) ?? noPane(id);
}

const tabSet = (layout: WorkspaceLayout, tab: LayoutTab): WorkspaceLayout => ({
  ...layout,
  tabs: layout.tabs.map((one) => (one.id === tab.id ? tab : one)),
});

function replaced(
  layout: WorkspaceLayout,
  id: PaneId,
  by: PaneNode,
): WorkspaceLayout {
  const tab = mustTab(layout, id);
  return tabSet(layout, {
    ...tab,
    root: withReplaced(tab.root, (node) => (isPane(node, id) ? by : undefined)),
  });
}

/** Pane `id` shows another page, over nothing it did not cover before. */
export function show(
  layout: WorkspaceLayout,
  id: PaneId,
  pageId: PageId,
): WorkspaceLayout {
  allowed(layout, "switch", [id]);
  return replaced(layout, id, {
    ...nodeOf(layout, id),
    pageId,
    given: highestGiven(layout) + 1,
  });
}

/** `pageId` over what pane `id` shows. */
export function cover(
  layout: WorkspaceLayout,
  id: PaneId,
  pageId: PageId,
): WorkspaceLayout {
  const { given: _given, ...pane } = nodeOf(layout, id);
  return replaced(layout, id, {
    ...pane,
    pageId,
    ...givenIn(layout, pageId),
    coveredIds: [...pane.coveredIds, pane.pageId],
  });
}

/**
 * What pane `id` covered last is shown in it again. A pane that covers nothing
 * goes, as `remove`.
 */
export function uncover(
  layout: WorkspaceLayout,
  id: PaneId,
): WorkspaceLayout | undefined {
  const { given: _given, ...pane } = nodeOf(layout, id);
  const back = pane.coveredIds.at(-1);
  if (back === undefined) {
    allowed(layout, "close", [id]);
    return remove(layout, id);
  }
  return replaced(layout, id, {
    ...pane,
    pageId: back,
    ...givenIn(layout, back),
    coveredIds: pane.coveredIds.slice(0, -1),
  });
}

/**
 * What pane `id` shows moved to a new pane to its right, with the keyboard.
 * Refused for a pane that covers nothing.
 */
export function detach(
  layout: WorkspaceLayout,
  id: PaneId,
  area?: LayoutArea,
): WorkspaceLayout {
  allowed(layout, "detach", [id]);
  const node = nodeOf(layout, id);
  if (node.coveredIds.length === 0)
    refuse(`ペーン ${id} は何にも重なっていないため、切り離せません。`);
  const alone: PaneNode = {
    ...leaf({ id: mintId(), pageId: node.pageId }),
    ...(node.given === undefined ? {} : { given: node.given }),
  };
  return splitWith(uncover(layout, id)!, id, "right", alone, alone.id, {
    focus: true,
    ...(area === undefined ? {} : { area }),
  });
}

/**
 * The layout without the pages that are gone, shown or covered. Undefined:
 * nothing is left. No lock is asked: the pages are gone.
 */
export function withoutPages(
  layout: WorkspaceLayout,
  gone: ReadonlySet<PageId>,
): WorkspaceLayout | undefined {
  let left: WorkspaceLayout | undefined = layout;
  for (const pane of allPanes(layout)) {
    const [shown, ...covered] = [
      pane.pageId,
      ...pane.coveredIds.toReversed(),
    ].filter((one) => !gone.has(one));
    if (left === undefined) return undefined;
    if (shown === undefined) left = remove(left, pane.id);
    else if (shown !== pane.pageId || covered.length < pane.coveredIds.length) {
      const { given: _given, ...bare } = pane;
      left = replaced(left, pane.id, {
        ...(shown === pane.pageId
          ? pane
          : { ...bare, ...givenIn(left, shown) }),
        pageId: shown,
        coveredIds: covered.toReversed(),
      });
    }
  }
  return left;
}

function mustTab(layout: WorkspaceLayout, id: PaneId): LayoutTab {
  return tabWith(layout, id) ?? noPane(id);
}

const tabOf = (layout: WorkspaceLayout, id: TabId): LayoutTab =>
  layout.tabs.find((tab) => tab.id === id) ?? noTab();

/**
 * What is the tab's own whatever becomes of its panes: a tab built again from
 * them (a split, a close, a move) keeps it.
 */
function ownOf(
  tab: LayoutTab,
): Pick<LayoutTab, "id" | "name" | "locked" | "broadcast"> {
  return {
    id: tab.id,
    ...(tab.name === undefined ? {} : { name: tab.name }),
    ...(tab.locked === true ? { locked: true as const } : {}),
    ...(tab.broadcast === true ? { broadcast: true as const } : {}),
  };
}

/**
 * The layout with a tab as it is now. Whenever the keyboard moves within the
 * tab, the pane that had it is remembered as its `previousId`; one that is gone
 * from the tab, or is the focused one, is dropped.
 */
function withTab(layout: WorkspaceLayout, tab: LayoutTab): WorkspaceLayout {
  const old = tabOf(layout, tab.id);
  const { previousId: given, ...rest } = tab;
  const candidate =
    old.focusedId === tab.focusedId ? (given ?? old.previousId) : old.focusedId;
  const kept =
    candidate !== undefined &&
    candidate !== tab.focusedId &&
    paneIdsOf(tab.root).includes(candidate);
  return tabSet(layout, {
    ...rest,
    ...(kept ? { previousId: candidate } : {}),
  });
}

function before(direction: LayoutDirection): boolean {
  return direction === "left" || direction === "up";
}

/**
 * Whether `after`, `before` with a pane come in at the left or right of
 * another, leaves every pane its least width: none is under the area's
 * `least` that was not as narrow before. A fixed pane has the width it was
 * given.
 */
function leavesRoom(
  before: WorkspaceLayout,
  after: WorkspaceLayout,
  area: LayoutArea,
): boolean {
  const least = area.least?.cols;
  if (least === undefined) return true;
  const was = new Map(layOut(before, area).map((one) => [one.id, one.width]));
  const fixed = new Set(
    allPanes(after)
      .filter((one) => one.fixed?.width !== undefined)
      .map((one) => one.id),
  );
  return layOut(after, area).every(
    (one) =>
      one.width >= least ||
      fixed.has(one.id) ||
      one.width >= (was.get(one.id) ?? least),
  );
}

interface PutBeside {
  readonly share?: number;
  readonly focus: boolean;
  readonly area?: LayoutArea;
  readonly bound?: boolean;
}

/**
 * A new page beside `of`, the panes of that row (or column) even with it
 * (`cameIn`). With `share` (0–1) it takes that much of the space `of` had, the
 * others as they were.
 *
 * With `area` (every split by a key, a line, the CLI or an open), one to the
 * left or right that would leave a pane of the row too narrow is stacked under
 * `of` instead (`leavesRoom`). Every other split is made as asked, however
 * small its panes come out.
 */
export function split(
  layout: WorkspaceLayout,
  of: PaneId,
  direction: LayoutDirection,
  pane: NewPane,
  options: PutBeside,
): WorkspaceLayout {
  const at = landingPane(layout, of);
  if (at !== of && options.bound === true)
    refuse("固定されたタブのペーンには、別のペーンを結べません。");
  if (at === undefined) return newTab(layout, pane, options.focus);
  if (options.bound === true && unitOf(layout, of).length > 1)
    refuse(`ペーン ${of} はすでに別のペーンと結ばれています。`);
  const added = newLeaf(layout, pane);
  const made = splitWith(layout, at, direction, added, added.id, options);
  // Made in another tab and given the keys: that tab is the one on screen.
  return at !== of && options.focus
    ? { ...made, activeId: tabWith(made, added.id)!.id }
    : made;
}

/**
 * `split` with a node made already: a new one, or one moved as it was (a
 * pane, or a bound pair). Beside `of`'s unit — a split asked from a member
 * of a pair lands beside the pair — unless the two are being bound.
 */
function splitWith(
  layout: WorkspaceLayout,
  of: PaneId,
  direction: LayoutDirection,
  added: LayoutNode,
  id: PaneId,
  options: PutBeside,
): WorkspaceLayout {
  const tab = mustTab(layout, of);
  const axis = axisOf(direction);
  const bind = options.bound === true;
  const target = bind ? nodeOf(layout, of) : unitNode(tab.root, of)!;
  const sizes = options.share === undefined ? "even" : "asked";
  const share = clamp(options.share ?? 0.5, 0.05, 0.95);
  const both = (old: LayoutChild): LayoutChild[] => {
    const kept = { ...old, weight: old.weight * (1 - share) };
    const came = coming(added, axis, old.weight * share);
    return before(direction) ? [...came, kept] : [kept, ...came];
  };
  const made: LayoutNode = {
    kind: "split",
    id: mintId<SplitId>(),
    axis,
    children: cameIn([{ node: target, weight: 1 }], axis, 0, both, sizes),
    ...(bind ? { bound: true as const } : {}),
  };
  const placed = (node: LayoutNode): LayoutNode | undefined => {
    if (node === target) return made;
    if (node.kind === "pane") return undefined;
    const at = node.children.findIndex((child) => child.node === target);
    if (at >= 0 && flowsInto(node, axis))
      return {
        ...node,
        children: cameIn(
          node.children,
          axis,
          at,
          bind ? (old) => [{ ...old, node: made }] : both,
          sizes,
        ),
      };
    return undefined;
  };
  const next = withTab(layout, {
    ...ownOf(tab),
    root: normal(withReplaced(tab.root, placed)),
    focusedId: options.focus ? id : tab.focusedId,
  });
  const { area, ...rest } = options;
  return area !== undefined &&
    axis === "row" &&
    sizes === "even" &&
    !bind &&
    !leavesRoom(layout, next, area)
    ? splitWith(layout, of, "down", added, id, rest)
    : next;
}

/** The new tab stands after the last. */
export function newTab(
  layout: WorkspaceLayout,
  pane: NewPane,
  focus: boolean,
): WorkspaceLayout {
  const added = newLeaf(layout, pane);
  return inNewTab(layout, added, added.id, focus);
}

function inNewTab(
  layout: WorkspaceLayout,
  root: LayoutNode,
  focusedId: PaneId,
  focus: boolean,
): WorkspaceLayout {
  const tab = { id: mintId<TabId>(), root, focusedId };
  return {
    tabs: [...layout.tabs, tab],
    activeId: focus ? tab.id : layout.activeId,
  };
}

/**
 * Its tab goes with its last pane; the keyboard goes to the pane that took its
 * place. Undefined: nothing is left.
 */
export function remove(
  layout: WorkspaceLayout,
  id: PaneId,
): WorkspaceLayout | undefined {
  const tab = tabWith(layout, id);
  if (tab === undefined) return layout;
  const taken = (node: LayoutNode): LayoutNode | undefined => {
    if (node.kind === "pane") return node.id === id ? undefined : node;
    const children = node.children.flatMap((child) => {
      const kept = taken(child.node);
      return kept === undefined ? [] : [{ ...child, node: kept }];
    });
    if (children.length === 0) return undefined;
    const places = (of: readonly LayoutChild[]) =>
      of.reduce((all, one) => all + panesAlong(one.node, node.axis), 0);
    return {
      ...node,
      children:
        places(children) < places(node.children)
          ? wentOut(node.children, children, node.axis)
          : children,
    };
  };
  const root = taken(tab.root);
  if (root === undefined) return withoutTab(layout, tab.id);
  const normalized = normal(root);
  const left = paneIdsOf(normalized);
  const order = paneIdsOf(tab.root);
  // The keyboard to the pane next to it in reading order: the one before,
  // else the one after.
  const at = order.indexOf(id);
  const heir =
    order
      .slice(0, at)
      .reverse()
      .find((one) => left.includes(one)) ?? left[0]!;
  return withTab(layout, {
    ...ownOf(tab),
    root: normalized,
    focusedId: tab.focusedId === id ? heir : tab.focusedId,
    ...(tab.zoomedId === undefined || tab.zoomedId === id
      ? {}
      : { zoomedId: tab.zoomedId }),
  });
}

/** Where a tab goes among the others. `next` and `prev` go round. */
export type TabPlace =
  /** From 0. */
  | { readonly kind: "place"; readonly at: number }
  | { readonly kind: "next" }
  | { readonly kind: "prev" };

function placeFrom(layout: WorkspaceLayout, place: TabPlace): number {
  const from = placeOfTab(layout, layout.activeId);
  switch (place.kind) {
    case "place":
      return place.at;
    case "next":
      return ringPlace(from + 1, layout.tabs.length);
    case "prev":
      return ringPlace(from - 1, layout.tabs.length);
  }
}

/** Undefined: no tab stands there. */
export const tabAtPlace = (
  layout: WorkspaceLayout,
  place: TabPlace,
): LayoutTab | undefined => layout.tabs[placeFrom(layout, place)];

export function selectTab(layout: WorkspaceLayout, id: TabId): WorkspaceLayout {
  return { ...layout, activeId: tabOf(layout, id).id };
}

/** The tab on screen to another place. */
export function moveTab(
  layout: WorkspaceLayout,
  place: TabPlace,
): WorkspaceLayout {
  const to = placeFrom(layout, place);
  if (tabOnScreen(layout)?.locked === true || layout.tabs[to]?.locked === true)
    throw new LockedRefusal(LOCKED["tab-move"]);
  if (layout.tabs[to] === undefined)
    refuse(`タブは ${String(layout.tabs.length)} 個で、その位置はありません。`);
  return {
    ...layout,
    tabs: moved(layout.tabs, placeOfTab(layout, layout.activeId), to),
  };
}

function withoutZoom(tab: LayoutTab): LayoutTab {
  const { zoomedId: _zoomed, ...rest } = tab;
  return rest;
}

/** Its tab is shown too; a zoom on another pane ends. */
export function focus(layout: WorkspaceLayout, id: PaneId): WorkspaceLayout {
  const tab = mustTab(layout, id);
  const zoomed = tab.zoomedId === id ? { zoomedId: id } : {};
  return {
    ...withTab(layout, {
      ...withoutZoom(tab),
      focusedId: id,
      ...zoomed,
    }),
    activeId: tab.id,
  };
}

/** A pane that fills its tab already is put back. */
export function zoom(layout: WorkspaceLayout, id: PaneId): WorkspaceLayout {
  const tab = mustTab(layout, id);
  if (tab.zoomedId === id) return withTab(layout, withoutZoom(tab));
  if (tab.root.kind === "pane")
    nothingThere(
      "このペーンはタブに 1 つだけで、すでにタブ全体を占めています。",
    );
  return withTab(layout, { ...tab, focusedId: id, zoomedId: id });
}

export function equalize(layout: WorkspaceLayout): WorkspaceLayout {
  const even = (node: LayoutNode): LayoutNode =>
    node.kind === "pane"
      ? node
      : {
          ...node,
          children: evened(
            node.children.map(({ node: child, weight }) => ({
              node: even(child),
              weight,
            })),
            node.axis,
          ),
        };
  const tab = tabOnScreen(layout)!;
  return withTab(layout, { ...tab, root: even(tab.root) });
}

/**
 * A border dragged: a split shared out as `sizes`, in the pixels the page drew
 * when it was let go (`sized`).
 */
export function divide(
  layout: WorkspaceLayout,
  id: SplitId,
  sizes: readonly number[],
): WorkspaceLayout {
  const holds = (node: LayoutNode): SplitNode | undefined =>
    node.kind === "pane"
      ? undefined
      : node.id === id
        ? node
        : node.children
            .map((child) => holds(child.node))
            .find((found) => found !== undefined);
  for (const tab of layout.tabs) {
    const split = holds(tab.root);
    const shared = split && sized(split, sizes);
    if (shared !== undefined)
      return withTab(layout, {
        ...tab,
        root: withReplaced(tab.root, (node) =>
          node === split ? shared : undefined,
        ),
      });
  }
  refuse(LAYOUT_MOVED_ON);
}

export function go(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): WorkspaceLayout {
  const tab = tabOnScreen(layout)!;
  if (tab.zoomedId !== undefined)
    nothingThere(
      "タブがズームされているため、画面のペーンの隣にペーンはありません。",
    );
  const next = neighbour(layout, direction, area);
  if (next === undefined)
    nothingThere(
      `フォーカスのあるペーンの${DIRECTION_WORDS[direction]}にペーンはありません。`,
    );
  return withTab(layout, { ...tab, focusedId: next });
}

/** Where `move` puts a pane, with the one it is bound to. */
export type MoveTo =
  /** Along a whole edge of its own tab. */
  | { readonly kind: "edge"; readonly side: LayoutDirection }
  | { readonly kind: "new-tab" }
  /** To the right of the focused pane of another tab. */
  | { readonly kind: "tab"; readonly tabId: TabId }
  | IntoTab;

/** Along a whole edge of a tab, or beside one pane of it. */
export type IntoTab =
  | {
      readonly kind: "tab-edge";
      readonly tabId: TabId;
      readonly side: LayoutDirection;
    }
  | {
      readonly kind: "beside";
      readonly paneId: PaneId;
      readonly side: LayoutDirection;
    };

/** The tab keeps its focus. */
function atEdge(
  layout: WorkspaceLayout,
  id: TabId,
  side: LayoutDirection,
  node: LayoutNode,
): WorkspaceLayout {
  const tab = tabOf(layout, id);
  const axis = axisOf(side);
  const here = asChildren(tab.root, axis);
  const root = normal({
    kind: "split",
    id: mintId(),
    axis,
    children: cameIn(
      here,
      axis,
      before(side) ? 0 : here.length - 1,
      (old) =>
        before(side)
          ? [...coming(node, axis, 1), old]
          : [old, ...coming(node, axis, 1)],
      "even",
    ),
  });
  return withTab(layout, { ...ownOf(tab), root, focusedId: tab.focusedId });
}

/** The tab `to` is in, which must take a pane. */
function tabInto(layout: WorkspaceLayout, to: IntoTab): LayoutTab {
  const into =
    to.kind === "beside" ? mustTab(layout, to.paneId) : tabOf(layout, to.tabId);
  allowed(layout, "add", [into.focusedId]);
  return into;
}

const putInto = (
  layout: WorkspaceLayout,
  to: IntoTab,
  node: LayoutNode,
  id: PaneId,
): WorkspaceLayout =>
  to.kind === "beside"
    ? splitWith(layout, to.paneId, to.side, node, id, { focus: false })
    : atEdge(layout, to.tabId, to.side, node);

/** All of tab `from` into another. It is gone; its panes keep their arrangement. */
export function joinTab(
  layout: WorkspaceLayout,
  from: TabId,
  to: IntoTab,
): WorkspaceLayout {
  const tab = tabOf(layout, from);
  allowed(layout, "arrange", paneIdsOf(tab.root));
  const into = tabInto(layout, to);
  if (into.id === from) refuse("タブを自分自身の中には移せません。");
  const without = withoutTab(layout, from)!;
  return putInto(
    layout.activeId === from ? { ...without, activeId: into.id } : without,
    to,
    tab.root,
    tab.focusedId,
  );
}

const ALONE_IN_ITS_TAB = "このペーンはタブに 1 つだけのため、";

/**
 * Put pane `id` (its unit) somewhere else. A move changes no focus: a tab
 * it stays in keeps the pane that had the keys, itself or another; the tab
 * it leaves gives them to a pane still there (`remove`), and the tab it
 * comes into keeps its own.
 */
export function move(
  layout: WorkspaceLayout,
  id: PaneId,
  to: MoveTo,
): WorkspaceLayout {
  const own = mustTab(layout, id);
  allowed(layout, "arrange", [id]);
  // A bound pair goes as one, as it is.
  const node = unitIn(layout, id);
  const ids = paneIdsOf(node);
  const alone = own.root === node;
  const taken = () =>
    ids.reduce<WorkspaceLayout | undefined>(
      (left, one) => left && remove(left, one),
      layout,
    )!;
  /** Moved within its tab: the tab as it was, the keys too, its panes as `placed` has them. */
  const within = (placed: WorkspaceLayout): WorkspaceLayout =>
    tabSet(placed, { ...withoutZoom(own), root: tabOf(placed, own.id).root });
  switch (to.kind) {
    case "new-tab":
      if (alone) nothingThere("このペーンはすでにタブに 1 つだけです。");
      return inNewTab(taken(), node, id, false);
    case "edge":
      if (alone) nothingThere(`${ALONE_IN_ITS_TAB}移る先の端がありません。`);
      return within(atEdge(taken(), own.id, to.side, node));
    case "tab":
      if (to.tabId === own.id) refuse("このペーンはすでにそのタブにあります。");
      return move(layout, id, {
        kind: "beside",
        paneId: tabOf(layout, to.tabId).focusedId,
        side: "right",
      });
    case "tab-edge":
    case "beside": {
      if (to.kind === "beside" && ids.includes(to.paneId))
        refuse("ペーンを自分自身の隣には移せません。");
      const into = tabInto(layout, to);
      if (to.kind === "tab-edge" && into.id === own.id)
        return move(layout, id, { kind: "edge", side: to.side });
      const placed = putInto(taken(), to, node, id);
      return into.id === own.id ? within(placed) : placed;
    }
  }
}

/**
 * The pane `swap` exchanges `id` with when it names none (Vim's `CTRL-W x`):
 * the next one in the split that holds it, else the one before. A split's
 * child that is a split of its own is entered at its first pane.
 */
export function swapPartner(
  layout: WorkspaceLayout,
  id: PaneId,
): PaneId | undefined {
  const { root } = mustTab(layout, id);
  const parent = parentOf(root, unitNode(root, id)!);
  if (parent === undefined) return undefined;
  const at = childHolding(parent, id);
  const other =
    parent.children[at + 1] ?? (at > 0 ? parent.children[at - 1] : undefined);
  return other === undefined ? undefined : paneIdsOf(other.node)[0];
}

const unitIn = (layout: WorkspaceLayout, id: PaneId): LayoutNode =>
  unitNode(mustTab(layout, id).root, id)!;

/**
 * Exchange two panes (tmux's `swap-pane`, Vim's `CTRL-W x`): each takes
 * the other's spot, in its tab or across tabs. In one tab the keyboard
 * stays with the page that had it; across tabs each tab's keyboard is
 * on whichever of the two is in it now. The tab on screen stays.
 */
export function swap(
  layout: WorkspaceLayout,
  id: PaneId,
  other: PaneId,
): WorkspaceLayout {
  if (id === other) refuse("ペーンを自分自身と入れ替えることはできません。");
  allowed(layout, "arrange", [id, other]);
  const a = unitIn(layout, id);
  const b = unitIn(layout, other);
  if (a === b) refuse("結ばれた 2 つのペーンの並びは入れ替えられません。");
  const [idsA, idsB] = [paneIdsOf(a), paneIdsOf(b)];
  // Not `withReplaced`: units of other widths change places, so a split that
  // was even is made even again (`withNodes`).
  const put = (node: LayoutNode): LayoutNode =>
    node === a
      ? b
      : node === b
        ? a
        : node.kind === "pane"
          ? node
          : withNodes(
              node,
              node.children.map((c) => put(c.node)),
            );
  const swapped = (one: PaneId): PaneId =>
    one === id || (one !== other && idsA.includes(one))
      ? other
      : one === other || idsB.includes(one)
        ? id
        : one;
  const tabs = layout.tabs.map((tab) => {
    const root = normal(put(tab.root));
    const here = paneIdsOf(root);
    if (here.join() === paneIdsOf(tab.root).join()) return tab;
    const focusedId = here.includes(tab.focusedId)
      ? tab.focusedId
      : swapped(tab.focusedId);
    // The zoom stays on the spot: whichever came to it.
    const zoomedId =
      tab.zoomedId === undefined
        ? undefined
        : here.includes(swapped(tab.zoomedId))
          ? swapped(tab.zoomedId)
          : tab.zoomedId;
    return {
      ...withoutZoom(tab),
      root,
      focusedId,
      ...(zoomedId === undefined ? {} : { zoomedId }),
    };
  });
  return { ...layout, tabs };
}

/**
 * Rotate the split that holds `id` (tmux's `rotate-window`, Vim's
 * `CTRL-W r`, `R` with `reverse`): each child moves one pane on — the
 * last to the first, or with `reverse` the first to the last — and the
 * shares stay where they are. The keyboard stays with its page.
 */
export function rotate(
  layout: WorkspaceLayout,
  id: PaneId,
  reverse: boolean,
): WorkspaceLayout {
  const tab = mustTab(layout, id);
  allowed(layout, "arrange", [id]);
  const parent = parentOf(tab.root, unitNode(tab.root, id)!);
  if (parent === undefined) nothingThere(`${ALONE_IN_ITS_TAB}回転できません。`);
  const nodes = parent.children.map((c) => c.node);
  const turned = reverse
    ? [...nodes.slice(1), nodes[0]!]
    : [nodes[nodes.length - 1]!, ...nodes.slice(0, -1)];
  const rotated = withNodes(parent, turned);
  return withTab(layout, {
    ...tab,
    root: withReplaced(tab.root, (node) =>
      node === parent ? rotated : undefined,
    ),
  });
}

/**
 * In cells of `area`: its width is set on the nearest split that lays it out
 * side by side, its height on the nearest that stacks it. Its siblings there
 * give or take the difference, in their shares.
 */
export function resize(
  layout: WorkspaceLayout,
  id: PaneId,
  size: PaneFixed,
  area: LayoutArea,
): WorkspaceLayout {
  const tab = mustTab(layout, id);
  let { root } = tab;
  for (const [axis, cells] of [
    ["row", size.width],
    ["column", size.height],
  ] as const) {
    if (cells === undefined) continue;
    const total = axis === "row" ? area.cols : area.rows;
    const sized = sizeIn(root, id, axis, cells, total, area);
    if (sized === undefined)
      nothingThere(`このペーンには、${NEIGHBOURS[axis]}がありません。`);
    root = sized;
  }
  return withTab(layout, { ...tab, root });
}

const NEIGHBOURS: Readonly<Record<SplitAxis, string>> = {
  row: "幅をやり取りする左右の隣のペーン",
  column: "高さをやり取りする上下の隣のペーン",
};

/**
 * `node` with `id`'s nearest `axis` split ancestor sized so the child holding
 * `id` is `cells` of the split's `extent`: a child fixed along it takes that as
 * its size from now on; any other is weighted against the children that are not
 * fixed. Undefined: no such split.
 */
function sizeIn(
  node: LayoutNode,
  id: PaneId,
  axis: SplitAxis,
  cells: number,
  extent: number,
  area: LayoutArea,
): LayoutNode | undefined {
  if (node.kind === "pane") return undefined;
  const sizes = splitCells(node, extent, area);
  const at = childHolding(node, id);
  if (at < 0) return undefined;
  const child = node.children[at]!;
  // The nearest split of that axis is the one sized.
  const own = node.axis === axis ? sizes[at]! : extent;
  const inner = sizeIn(child.node, id, axis, cells, own, area);
  if (inner !== undefined)
    return {
      ...node,
      children: node.children.map((one, i) =>
        i === at ? { ...one, node: inner } : one,
      ),
    };
  if (node.axis !== axis) return undefined;
  const others = node.children.length - 1;
  const target = clamp(cells, 1, extent - others);
  if (fixedAlong(child.node, axis) !== undefined)
    return {
      ...node,
      children: node.children.map((one, i) =>
        i === at
          ? {
              ...one,
              node: withFixed(one.node, axis, target * cellAlong(area, axis)),
            }
          : one,
      ),
    };
  const free = node.children
    .map((_, i) => i)
    .filter((i) => fixedAlong(node.children[i]!.node, axis) === undefined);
  if (free.length === 1)
    refuse(
      `このペーンと${NEIGHBOURS[axis]}は、どれもサイズが固定されています（pane fix）。`,
    );
  const room = free.reduce((total, i) => total + sizes[i]!, 0);
  const wanted = Math.min(room - (free.length - 1), target);
  const whole = free.reduce((total, i) => total + node.children[i]!.weight, 0);
  const weight = (wanted / room) * whole;
  const scale = (whole - weight) / (whole - child.weight);
  return {
    ...node,
    children: node.children.map((one, i) =>
      i === at
        ? { node: one.node, weight }
        : {
            node: one.node,
            weight: free.includes(i) ? one.weight * scale : one.weight,
          },
    ),
  };
}

/**
 * Nothing moves: fixed, a pane keeps its width and height as they are now;
 * freed, its split's children are weighted by the sizes they have now, so it
 * shares by the size it had.
 */
export function fixSize(
  layout: WorkspaceLayout,
  id: PaneId,
  to: SwitchWord,
  area: LayoutArea,
): WorkspaceLayout {
  const node = nodeOf(layout, id);
  const on = switched(to, node.fixed !== undefined);
  if (on === (node.fixed !== undefined)) return layout;
  const tab = mustTab(layout, id);
  if (on) {
    const cells = cellsOfPane(layout, area, id)!;
    const fixed: PaneFixed = {
      width: cells.width * cellAlong(area, "row"),
      height: cells.height * cellAlong(area, "column"),
    };
    return replaced(layout, id, { ...node, fixed });
  }
  const { fixed: _fixed, ...free } = node;
  const freed = (
    here: LayoutNode,
    width: number,
    height: number,
  ): LayoutNode => {
    if (here.kind === "pane") return here.id === id ? free : here;
    const row = here.axis === "row";
    const sizes = splitCells(here, row ? width : height, area);
    const holds = here.children.some((child) => isPane(child.node, id));
    return {
      ...here,
      children: here.children.map((child, i) => {
        const node = freed(
          child.node,
          row ? sizes[i]! : width,
          row ? height : sizes[i]!,
        );
        return holds ? { node, weight: sizes[i]! } : { ...child, node };
      }),
    };
  };
  return withTab(layout, {
    ...tab,
    root: freed(tab.root, area.cols, area.rows),
  });
}

/** An empty name gives the tab on screen back its focused pane's label. */
export function renameTab(
  layout: WorkspaceLayout,
  name: string,
): WorkspaceLayout {
  const tab = tabOnScreen(layout)!;
  const { name: _old, ...rest } = tab;
  const trimmed = name.trim();
  return withTab(layout, trimmed === "" ? rest : { ...rest, name: trimmed });
}

/** What is typed in one terminal of a broadcasting tab goes to all it shows. */
export function setBroadcast(
  layout: WorkspaceLayout,
  id: TabId,
  to: SwitchWord,
): WorkspaceLayout {
  const { broadcast, ...tab } = tabOf(layout, id);
  const on = switched(to, broadcast === true);
  return on === (broadcast === true)
    ? layout
    : withTab(layout, on ? { ...tab, broadcast: true } : tab);
}
