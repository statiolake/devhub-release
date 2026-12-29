/**
 * A Workspace's layout, DevHub's own (`docs/decisions/layout.md`, record 1):
 * its tabs, the panes in each, and the pages each pane holds. A pane is
 * named by the id of the page it shows (`r` and eight letters or digits; a
 * terminal page's PTY has the same id). Pure: every operation answers a new layout or says
 * why not, and nothing here knows what a page runs, how it is drawn or
 * what holds its process.
 *
 * A tab's panes are a tree of splits. A `row` split puts its children side
 * by side, left to right; a `column` split stacks them, top to bottom. Each
 * child has a weight: its share of the split is its weight over the sum of
 * its siblings'. A split has two children or more (one left alone takes its
 * parent's pane), and no child of a split is a split of the same axis (it
 * is flattened into its parent): so a layout has one spelling, and `pane
 * list` reads the same tree a page draws.
 *
 * A pane may keep its size whatever becomes of the panes around it, as
 * Vim's 'winfixwidth' and 'winfixheight' (`PaneFixed`, `pane fix`): along
 * the split it is in, it takes its own size and its siblings share the
 * rest by their weights (`splitShares`, the one rule both placements read).
 *
 * **A pane that comes into a split or goes out of it leaves the split
 * even** (`cameIn`, `wentOut`), as Vim's 'equalalways' in the split's own
 * direction: its children get the same weight, and nothing the other way
 * and nothing inside another split changes. A pane that only came and went
 * leaves the sizes as they were before it.
 *
 * Where the panes are in cells (`layOut`) is worked out from the weights
 * over the area the page last measured for the Workspace's terminal (its
 * `LayoutArea`), so `pane list`, `pane resize 40` and `pane go left` answer
 * in the cells the person sees.
 *
 * A pane is a leaf of the tree; what it shows is a _page_
 * (`docs/decisions/layout.md`, record 2). Whether a page is owned by its
 * pane is the one property of its kind (`OWNED`): an owned page — a
 * terminal's PTY, an Agent, an Editor window — is made for its pane, ends
 * when its pane closes and is never shown twice; a shared page — a browser
 * tab, an extension's page, the group chat, an Orchestrator's board — lives
 * in its Workspace, and panes show it: one live rendering, every other
 * pane showing it a dimmed placeholder until the rendering comes back to
 * it (`drawnElsewhere`).
 *
 * A pane holds a stack of pages and shows the top one (`pushPage`, `pop`;
 * the leaf is its top, `under` what it covers): `devhub <file>` typed in a
 * terminal puts an Editor window over that terminal, and closing the
 * window shows the terminal again. The pane is named by what it shows:
 * its id is its top's.
 */

import { tabPlace } from "./tabNames.js";
import { clamp } from "./clamp.js";
import { moved } from "./moved.js";
import { ringPlace } from "./ringPlace.js";
import type { PageId } from "./pageId.js";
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
  covered,
  fixedAlong,
  type LayoutChild,
  type LayoutNode,
  type LayoutTab,
  allPanes,
  paneShown,
  normal,
  type PaneFixed,
  paneIdsOf,
  type PaneNode,
  panesShowing,
  type SplitAxis,
  type SwitchWord,
  tabIndexOf,
  type TabStep,
  type WorkspaceLayout,
  panesOfTab,
  flowsInto,
  sizeAlong,
  tabOnScreen,
  isPane,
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
import {
  OWNED,
  pageKindWords,
  holdsPage,
  pageHeld,
  type PageRef,
  VIEWS,
  type PageName,
  pageRef,
} from "./pageKinds.js";
import { Refusal } from "./refusal.js";

const LAYOUT_MOVED_ON = "境界をドラッグしている間にレイアウトが変わりました。";

const PINNED_TAB = "このタブは固定されているため、";

/** An operation that cannot be done, in words for the person (`Refusal`). */
export class LayoutRefusal extends Refusal {}

/**
 * A locked tab's refusal. A key the person pressed is answered by the
 * tab's lock mark instead of these words; where the command was typed
 * (a `:` line, the CLI) the words are the answer.
 */
export class LockedRefusal extends LayoutRefusal {}

/**
 * There is nothing there for it: no pane that way, no other pane in the tab.
 * A key the person pressed is answered by the pane's own edge instead of
 * these words, which stay the answer where the command was typed.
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

/** What an operation does to the tree, as the constraints read it. */
export type LayoutAct =
  | "add"
  | "close"
  | "arrange"
  | "detach"
  | "switch"
  | "tab-move";

/** Why a locked tab refuses each, as the person reads it. */
const LOCKED: Readonly<Record<LayoutAct, string>> = {
  add: `${PINNED_TAB}ペーンを加えられません。`,
  close: `${PINNED_TAB}ペーンを閉じられません。`,
  arrange: `${PINNED_TAB}ペーンを並べ替えられません。`,
  detach: `${PINNED_TAB}ページを別のペーンに切り離せません。`,
  switch: `${PINNED_TAB}ペーンに映すものを替えられません。`,
  "tab-move": "固定されたタブの位置は変えられません。",
};

/**
 * Refuse `act` on a pane of a locked tab (`panes`): the tab's panes and
 * their arrangement are fixed, and it is never closed. The tabs beside it
 * are ordinary. (A pane the person asks for in it with their own hand is
 * refused like the rest; one asked for on another's behalf is made in an
 * ordinary tab: `landingPane`.)
 */
export function allowed(
  layout: WorkspaceLayout | undefined,
  act: LayoutAct,
  panes: readonly PageId[] = [],
): void {
  if (layout === undefined) return;
  if (panes.some((id) => lockedAt(layout, id)))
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
  id: PageId,
): PageId | undefined {
  const from = tabIndexOf(layout, id);
  if (from === undefined || layout.tabs[from]!.locked !== true) return id;
  const near = layout.tabs
    .map((tab, index) => ({ tab, index }))
    .filter((one) => one.tab.locked !== true)
    .sort(
      (a, b) =>
        Math.abs(a.index - from) - Math.abs(b.index - from) ||
        b.index - a.index,
    )[0];
  return near?.tab.focused;
}

/** Where the locked tab is; undefined: the layout has none. */
export function lockedTab(
  layout: WorkspaceLayout | undefined,
): number | undefined {
  const at = layout?.tabs.findIndex((tab) => tab.locked === true) ?? -1;
  return at === -1 ? undefined : at;
}

/**
 * The layout with its locked tab, first, holding exactly `pages`, side by
 * side: made when there is none (what was on screen stays on screen), and
 * a pane of it whose page is another now showing that one, at its id.
 * The caller sees that neither page is shown elsewhere.
 */
export function lockedPair(
  layout: WorkspaceLayout | undefined,
  /** Each with the id of the pane made for it, where one is made. */
  pages: readonly [PageRef, PageRef],
  /** What the tab is called. */
  name?: string,
): WorkspaceLayout {
  const found = lockedTab(layout) ?? -1;
  // One that does not hold two panes (a file written by hand) is made again.
  const whole =
    layout !== undefined &&
    found >= 0 &&
    paneIdsOf(layout.tabs[found]!.root).length === 2;
  if (layout !== undefined && found >= 0 && !whole)
    return lockedPair(withoutLocked(layout), pages, name);
  const index = found;
  if (layout === undefined || index < 0) {
    const [left, right] = pages.map(leaf);
    const tab: LayoutTab = {
      root: {
        kind: "split",
        axis: "row",
        children: [
          { node: left!, weight: 3 },
          { node: right!, weight: 2 },
        ],
      },
      ...(name === undefined ? {} : { name }),
      focused: right!.id,
      locked: true,
    };
    return layout === undefined
      ? { tabs: [tab], active: 0 }
      : { tabs: [tab, ...layout.tabs], active: layout.active + 1 };
  }
  const tab = layout.tabs[index]!;
  const held = panesOfTab(tab);
  let next = layout;
  held.forEach((pane, at) => {
    const want = pages[at];
    if (want === undefined) return;
    const base = pane.under?.[0] ?? pane;
    // One with no page to show yet is matched by that, not by its id
    // (`holdsPage`): the pane there stays.
    if (base.of === want.of && base.page === want.page) return;
    // A pane's page is never replaced: the page it is for now is a new
    // pane in its place (`replaced` hands it the keys, if it had them).
    next = replaced(next, pane.id, leaf(want));
  });
  return next;
}

/** The layout without its locked tab: undefined when that was all of it. */
export function withoutLocked(
  layout: WorkspaceLayout,
): WorkspaceLayout | undefined {
  const tabs = layout.tabs.filter((tab) => tab.locked !== true);
  if (tabs.length === layout.tabs.length) return layout;
  if (tabs.length === 0) return undefined;
  const before = layout.tabs
    .slice(0, layout.active)
    .filter((tab) => tab.locked === true).length;
  return {
    tabs,
    active: clamp(layout.active - before, 0, tabs.length - 1),
  };
}

/** Whether the tab pane `id` is in is locked. */
export function lockedAt(layout: WorkspaceLayout, id: PageId): boolean {
  const tab = tabIndexOf(layout, id);
  return tab !== undefined && layout.tabs[tab]!.locked === true;
}

/** The node an operation on pane `id` acts on: its bound pair, else itself. */
function unitNode(root: LayoutNode, id: PageId): LayoutNode | undefined {
  if (root.kind === "pane") return root.id === id ? root : undefined;
  if (root.bound === true && root.children.some((c) => isPane(c.node, id)))
    return root;
  for (const child of root.children) {
    const found = unitNode(child.node, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The panes an operation on `id` takes together: the two of its bound
 * pair, in their order, else itself.
 */
export function unitOf(layout: WorkspaceLayout, id: PageId): readonly PageId[] {
  for (const tab of layout.tabs) {
    const unit = unitNode(tab.root, id);
    if (unit !== undefined) return paneIdsOf(unit);
  }
  return [id];
}

/** The split holding `target` as a child of its own. */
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

/** A layout of one tab holding one page. */
export function single(page: PageRef): WorkspaceLayout {
  return { tabs: [{ root: leaf(page), focused: page.id }], active: 0 };
}

/** A page's node: a new one, or one moved, as it was. */
function leaf(page: PageRef): PaneNode {
  return { ...page, kind: "pane" };
}

/**
 * A new pane in a tab of its own: the layout's last, or the whole layout
 * when there is none yet. How an owned page with no pane is taken in. With
 * `at`, one on screen stands at that index: a page opened again where it was,
 * or as near as the tabs there are now let it.
 */
export function putInNewTab(
  layout: WorkspaceLayout | undefined,
  page: PageRef,
  focus: boolean,
  at?: number,
): WorkspaceLayout {
  if (layout === undefined) return single(page);
  const next = newTab(layout, page, focus);
  if (at === undefined || !focus) return next;
  const to = Math.min(at, next.tabs.length - 1);
  return maySitAt(next, to) ? moveTab(next, to) : next;
}

/** Whether a tab may be moved to index `to`: there is one there, and it is not the locked tab. */
export function maySitAt(layout: WorkspaceLayout, to: number): boolean {
  const there = layout.tabs[to];
  return there !== undefined && there.locked !== true;
}

/** Where a new pane is laid out, and whether it has the keys there. */
export type PanePlace =
  /** A tab of its own (`putInNewTab`). */
  | { readonly kind: "tab"; readonly focus: boolean; readonly at?: number }
  /**
   * Beside a pane, at a size of the Workspace's area; or, that pane's tab
   * locked, where `landingPane` says.
   */
  | {
      readonly kind: "beside";
      readonly pane: PageId;
      readonly direction: LayoutDirection;
      readonly size?: PaneSize;
      readonly area: LayoutArea;
      readonly bound?: true;
      readonly focus: boolean;
    }
  /** Over a pane, or over what covers it already (`pushPage`). */
  | { readonly kind: "over"; readonly pane: PageId };

/** There is no layout for an operation on one (`workspace`: its name, where it is known). */
export function nothingLaidOut(workspace = "ワークスペース"): never {
  const nothing = `${workspace} には何も並んでいません。`;
  throw new NothingThereRefusal(
    `${nothing}'pane tab new' でターミナルを始めてください。`,
    `${nothing}先にターミナルを始めてください。`,
  );
}

/** `page` in a new pane at `place`. */
export function laidAt(
  layout: WorkspaceLayout | undefined,
  page: PageRef,
  place: PanePlace,
): WorkspaceLayout {
  if (place.kind === "tab")
    return putInNewTab(layout, page, place.focus, place.at);
  if (layout === undefined) nothingLaidOut();
  if (place.kind === "over")
    return pushPage(layout, topOf(layout, place.pane), page);
  const { direction, size, area, focus } = place;
  // A locked tab takes no pane: the size asked is of the pane it goes
  // beside instead (none, when it is a tab of its own).
  const beside = landingPane(layout, place.pane) ?? place.pane;
  const from = layOut(layout, area).find((one) => one.id === beside);
  if (from === undefined) noPane(place.pane);
  const extent = from[sizeAlong(axisOf(direction))];
  return split(layout, place.pane, direction, page, {
    ...(size === undefined
      ? {}
      : {
          share: "percent" in size ? size.percent / 100 : size.cells / extent,
        }),
    focus,
    area,
    ...(place.bound === true ? { bound: true } : {}),
  });
}

/** The pane that shows `pane`'s page, or what covers it now. */
export function topOf(layout: WorkspaceLayout, pane: PageId): PageId {
  const top = covered(layout).find((one) => one.ref.id === pane)?.top ?? pane;
  return (paneShown(layout, top) ?? noPane(pane)).id;
}

/** No pane of the layout is `id`. */
export function noPane(id: PageId): never {
  throw new Refusal(
    `ペーン ${id} はありません。`,
    "そのペーンはもうありません。",
  );
}

/** No tab of the layout is number `number`, as the person counts them: from 1. */
export function noTab(index: number): never {
  refuse(`${tabPlace(index)} はありません。`);
}

/**
 * The node a new page is placed as: refused when its id is there
 * already, or when its kind's page is owned by its pane and shown
 * already; given the rendering when its page is shown elsewhere.
 */
function newLeaf(layout: WorkspaceLayout, page: PageRef): PaneNode {
  if (tabIndexOf(layout, page.id) !== undefined)
    refuse(`ペーン ${page.id} はすでにあります。`);
  const beneath = covered(layout).find(
    (one) =>
      one.ref.id === page.id ||
      (OWNED[page.of] && holdsPage(one.ref, page.of, pageHeld(page))),
  );
  if (beneath !== undefined)
    refuse(
      `${pageKindWords(page.of)} ${pageHeld(page)} はすでにペーン ${beneath.top} の下にあります。`,
    );
  const elsewhere = panesShowing(layout, page.of, pageHeld(page));
  if (elsewhere.length === 0) return leaf(page);
  if (OWNED[page.of])
    refuse(
      `${pageKindWords(page.of)} ${pageHeld(page)} はすでにペーン ${elsewhere[0]!} に表示されています。同じものを 2 か所には表示しません。`,
    );
  return { ...leaf(page), given: highestGiven(layout) + 1 };
}

/** Which child of a split has the page, itself or further in; -1: none. */
function childHolding(
  node: Extract<LayoutNode, { kind: "split" }>,
  id: PageId,
): number {
  return node.children.findIndex((child) => paneIdsOf(child.node).includes(id));
}

/** The node of a page of the layout. */
function nodeOf(layout: WorkspaceLayout, id: PageId): PaneNode {
  return paneShown(layout, id) ?? noPane(id);
}

/** `layout` with `tab` in the place of its tab at `index`. */
const tabSet = (
  layout: WorkspaceLayout,
  index: number,
  tab: LayoutTab,
): WorkspaceLayout => ({
  ...layout,
  tabs: layout.tabs.map((one, i) => (i === index ? tab : one)),
});

/** A tab with one of its panes replaced by another node. */
function replaced(
  layout: WorkspaceLayout,
  id: PageId,
  by: PaneNode,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  const named = (one: PageId) => (one === id ? by.id : one);
  // Not `withTab`: the keyboard did not move, the pane it is on was renamed.
  const next: LayoutTab = {
    ...tab,
    root: withReplaced(tab.root, (node) => (isPane(node, id) ? by : undefined)),
    focused: named(tab.focused),
    ...(tab.previous === undefined ? {} : { previous: named(tab.previous) }),
    ...(tab.zoomed === undefined ? {} : { zoomed: named(tab.zoomed) }),
  };
  return tabSet(layout, index, next);
}

/**
 * Put a new page over pane `onto`: the pane shows it, and what it
 * showed stays under it. The keyboard, the zoom and the tab's memory of
 * the pane follow the pane.
 */
export function pushPage(
  layout: WorkspaceLayout,
  onto: PageId,
  page: PageRef,
): WorkspaceLayout {
  const old = nodeOf(layout, onto);
  const top = newLeaf(layout, page);
  const { kind: _kind, under, given: _given, ...ref } = old;
  return replaced(layout, onto, { ...top, under: [...(under ?? []), ref] });
}

/**
 * Take what pane `id` shows off its pane: what it covered last is shown
 * again, in its pane, with whatever the pane had (the keyboard, the
 * zoom). A pane with nothing under goes, as `remove`.
 */
export function pop(
  layout: WorkspaceLayout,
  id: PageId,
): WorkspaceLayout | undefined {
  if (tabIndexOf(layout, id) === undefined) return layout;
  const under = nodeOf(layout, id).under ?? [];
  const back = under.at(-1);
  if (back === undefined) {
    allowed(layout, "close", [id]);
    return remove(layout, id);
  }
  const rest = under.slice(0, -1);
  const shownElsewhere =
    !OWNED[back.of] && panesShowing(layout, back.of, pageHeld(back)).length > 0;
  return replaced(layout, id, {
    ...leaf(back),
    ...(shownElsewhere ? { given: highestGiven(layout) + 1 } : {}),
    ...(rest.length === 0 ? {} : { under: rest }),
  });
}

/**
 * What pane `id` shows taken off its pane and made an ordinary pane to
 * its right, with the keyboard; the pane shows what it covered. Refused
 * for a pane over nothing.
 */
export function detach(
  layout: WorkspaceLayout,
  id: PageId,
  area?: LayoutArea,
): WorkspaceLayout {
  allowed(layout, "detach", [id]);
  const node = nodeOf(layout, id);
  const back = node.under?.at(-1);
  if (back === undefined)
    refuse(`ペーン ${id} は何にも重なっていないため、切り離せません。`);
  const beneath = pop(layout, id)!;
  const { under: _under, ...alone } = node;
  return splitWith(beneath, back.id, "right", alone, alone.id, {
    focus: true,
    ...(area === undefined ? {} : { area }),
  });
}

/**
 * The layout without the pages that are gone, wherever they are:
 * shown (what each covered is shown again, as `pop`) or under another page.
 * Undefined: nothing is left. No lock is asked: the pages are gone.
 */
export function withoutPages(
  layout: WorkspaceLayout,
  /** Asked of each page and the pane that holds it. */
  gone: (page: PageRef, pane: PageId) => boolean,
): WorkspaceLayout | undefined {
  let left = covered(layout)
    .filter((one) => gone(one.ref, one.top))
    .reduce((now, one) => uncover(now, one.ref.id), layout);
  for (const pane of allPanes(left).filter((one) => gone(one, one.id))) {
    const kept =
      pane.under === undefined ? remove(left, pane.id) : pop(left, pane.id);
    if (kept === undefined) return undefined;
    left = kept;
  }
  return left;
}

/** A covered page taken from under its pane: its page is gone. */
export function uncover(layout: WorkspaceLayout, id: PageId): WorkspaceLayout {
  const holder = covered(layout).find((one) => one.ref.id === id);
  if (holder === undefined) return layout;
  const node = nodeOf(layout, holder.top);
  const rest = (node.under ?? []).filter((one) => one.id !== id);
  const { under: _under, ...bare } = node;
  return replaced(layout, holder.top, {
    ...bare,
    ...(rest.length === 0 ? {} : { under: rest }),
  });
}

function mustTab(layout: WorkspaceLayout, id: PageId): number {
  const tab = tabIndexOf(layout, id);
  if (tab === undefined) noPane(id);
  return tab;
}

/**
 * What is the tab's own whatever becomes of its panes: its name, its lock
 * and its broadcast. A tab built again from its panes (a split, a close, a
 * move) keeps them.
 */
function ownOf(
  tab: LayoutTab,
): Pick<LayoutTab, "name" | "locked" | "broadcast"> {
  return {
    ...(tab.name === undefined ? {} : { name: tab.name }),
    ...(tab.locked === true ? { locked: true as const } : {}),
    ...(tab.broadcast === true ? { broadcast: true as const } : {}),
  };
}

/**
 * The layout with tab `index` replaced. Whenever the keyboard moves within
 * the tab, the pane that had it is remembered as its `previous`; a
 * `previous` that is gone from the tab, or is the focused one, is dropped.
 */
function withTab(
  layout: WorkspaceLayout,
  index: number,
  tab: LayoutTab,
): WorkspaceLayout {
  const old = layout.tabs[index];
  const { previous: given, ...rest } = tab;
  const candidate =
    old !== undefined && old.focused !== tab.focused
      ? old.focused
      : (given ?? old?.previous);
  const here = paneIdsOf(tab.root);
  const previous =
    candidate !== undefined &&
    candidate !== tab.focused &&
    here.includes(candidate)
      ? { previous: candidate }
      : {};
  const next: LayoutTab = { ...rest, ...previous };
  return tabSet(layout, index, next);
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

/** How a page is put beside another: its part of the room, and whether it takes the keys. */
interface PutBeside {
  readonly share?: number;
  readonly focus: boolean;
  readonly area?: LayoutArea;
  /** The new pane and `of` are bound (`unitOf`). */
  readonly bound?: boolean;
}

/**
 * A new page beside `of`, in `direction` of it, the panes of that row (or
 * column) even with it (`cameIn`). With `share` (0–1) it takes that much of
 * the space `of` had, the others as they were. Focused when `focus`.
 *
 * With `area` (every split by a key, a line, the CLI or an open), one to
 * the left or right that would leave a pane, this one or another of the
 * row, under the area's least width is stacked under `of` instead
 * (`leavesRoom`). Every other split is made as asked, however small its
 * panes come out: nothing is moved to another pane and nothing is refused.
 */
export function split(
  layout: WorkspaceLayout,
  of: PageId,
  direction: LayoutDirection,
  page: PageRef,
  options: PutBeside,
): WorkspaceLayout {
  const at = landingPane(layout, of);
  if (at !== of && options.bound === true)
    refuse("固定されたタブのペーンには、別のペーンを結べません。");
  if (at === undefined) return newTab(layout, page, options.focus);
  if (options.bound === true && unitOf(layout, of).length > 1)
    refuse(`ペーン ${of} はすでに別のペーンと結ばれています。`);
  const added = newLeaf(layout, page);
  const made = splitWith(layout, at, direction, added, added.id, options);
  // Made in another tab and given the keys: that tab is the one on screen.
  return at !== of && options.focus
    ? { ...made, active: tabIndexOf(made, added.id)! }
    : made;
}

/**
 * `split` with a node made already: a new one, or one moved as it was (a
 * pane, or a bound pair). Beside `of`'s unit — a split asked from a member
 * of a pair lands beside the pair — unless the two are being bound.
 */
function splitWith(
  layout: WorkspaceLayout,
  of: PageId,
  direction: LayoutDirection,
  added: LayoutNode,
  id: PageId,
  options: PutBeside,
): WorkspaceLayout {
  const index = mustTab(layout, of);
  const tab = layout.tabs[index]!;
  const axis = axisOf(direction);
  const bind = options.bound === true;
  const target = bind ? nodeOf(layout, of) : unitNode(tab.root, of)!;
  const sizes = options.share === undefined ? "even" : "asked";
  const share = clamp(options.share ?? 0.5, 0.05, 0.95);
  /** The target as a child of a split of `axis`, and what came beside it. */
  const both = (old: LayoutChild): LayoutChild[] => {
    const kept = { ...old, weight: old.weight * (1 - share) };
    const came = coming(added, axis, old.weight * share);
    return before(direction) ? [...came, kept] : [kept, ...came];
  };
  const made: LayoutNode = {
    kind: "split",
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
  const next = withTab(layout, index, {
    ...ownOf(tab),
    root: normal(withReplaced(tab.root, placed)),
    focused: options.focus ? id : tab.focused,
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

/** A new tab holding one page, after the last; shown when `focus`. */
export function newTab(
  layout: WorkspaceLayout,
  page: PageRef,
  focus: boolean,
): WorkspaceLayout {
  const added = newLeaf(layout, page);
  return tabWith(layout, added, added.id, focus);
}

function tabWith(
  layout: WorkspaceLayout,
  node: LayoutNode,
  focused: PageId,
  focus: boolean,
): WorkspaceLayout {
  const tabs = [...layout.tabs, { root: node, focused }];
  return { tabs, active: focus ? tabs.length - 1 : layout.active };
}

/**
 * Take a page out. Its tab goes with its last pane; the keyboard goes
 * to the pane that took its pane. Undefined: nothing is left.
 */
export function remove(
  layout: WorkspaceLayout,
  id: PageId,
): WorkspaceLayout | undefined {
  const index = tabIndexOf(layout, id);
  if (index === undefined) return layout;
  const tab = layout.tabs[index]!;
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
  return withTab(layout, index, {
    ...ownOf(tab),
    root: normalized,
    focused: tab.focused === id ? heir : tab.focused,
    ...(tab.zoomed === undefined || tab.zoomed === id
      ? {}
      : { zoomed: tab.zoomed }),
  });
}

/** The index `to` names: itself, or the tab after or before the one on screen (round). */
const tabTo = (layout: WorkspaceLayout, to: number | TabStep): number =>
  typeof to === "number"
    ? to
    : ringPlace(layout.active + (to === "next" ? 1 : -1), layout.tabs.length);

/** Show a tab: by index, or the next or previous one (round). */
export function selectTab(
  layout: WorkspaceLayout,
  tab: number | TabStep,
): WorkspaceLayout {
  const active = tabTo(layout, tab);
  if (active < 0 || active >= layout.tabs.length) noTab(active);
  return { ...layout, active };
}

/** Move the tab on screen to a place: an index, or the next or previous one's (round). */
export function moveTab(
  layout: WorkspaceLayout,
  place: number | TabStep,
): WorkspaceLayout {
  const to = tabTo(layout, place);
  if (tabOnScreen(layout)?.locked === true || layout.tabs[to]?.locked === true)
    throw new LockedRefusal(LOCKED["tab-move"]);
  if (to < 0 || to >= layout.tabs.length)
    refuse(
      `${tabPlace(to)} はありません。タブは ${String(layout.tabs.length)} 個です。`,
    );
  return { tabs: moved(layout.tabs, layout.active, to), active: to };
}

/** The tab as it is, but zoomed on nothing. */
function withoutZoom(tab: LayoutTab): LayoutTab {
  const { zoomed: _zoomed, ...rest } = tab;
  return rest;
}

/** Show the page's tab and give it the keyboard; a zoom on another ends. */
export function focus(layout: WorkspaceLayout, id: PageId): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  const zoomed = tab.zoomed === id ? { zoomed: id } : {};
  return {
    ...withTab(layout, index, {
      ...withoutZoom(tab),
      focused: id,
      ...zoomed,
    }),
    active: index,
  };
}

/** Fill the tab with the page, or put it back. */
export function zoom(layout: WorkspaceLayout, id: PageId): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  if (tab.zoomed === id) return withTab(layout, index, withoutZoom(tab));
  if (tab.root.kind === "pane")
    nothingThere(
      "このペーンはタブに 1 つだけで、すでにタブ全体を占めています。",
    );
  return withTab(layout, index, { ...tab, focused: id, zoomed: id });
}

/** Every split of the tab on screen even. */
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
  return withTab(layout, layout.active, { ...tab, root: even(tab.root) });
}

/**
 * A border dragged: the split at `path` in tab `tab` (its children's
 * indices from the tab's root) shared out as `sizes`, one per child, in
 * the pixels the page drew when it was let go (`sized`).
 */
export function divide(
  layout: WorkspaceLayout,
  tab: number,
  path: readonly number[],
  sizes: readonly number[],
): WorkspaceLayout {
  const at = layout.tabs[tab];
  if (at === undefined) noTab(tab);
  const weigh = (node: LayoutNode, rest: readonly number[]): LayoutNode => {
    if (node.kind === "pane") refuse(LAYOUT_MOVED_ON);
    if (rest.length === 0) return sized(node, sizes) ?? refuse(LAYOUT_MOVED_ON);
    const [first, ...more] = rest;
    const child = node.children[first!];
    if (child === undefined) refuse(LAYOUT_MOVED_ON);
    return {
      ...node,
      children: node.children.map((one, i) =>
        i === first ? { ...one, node: weigh(child.node, more) } : one,
      ),
    };
  };
  return withTab(layout, tab, { ...at, root: weigh(at.root, path) });
}

/** Give the keyboard to the pane beside the focused one. */
export function go(
  layout: WorkspaceLayout,
  direction: LayoutDirection,
  area: LayoutArea,
): WorkspaceLayout {
  const tab = tabOnScreen(layout)!;
  if (tab.zoomed !== undefined)
    nothingThere(
      "タブがズームされているため、画面のペーンの隣にペーンはありません。",
    );
  const next = neighbour(layout, direction, area);
  if (next === undefined)
    nothingThere(
      `フォーカスのあるペーンの${DIRECTION_WORDS[direction]}にペーンはありません。`,
    );
  return withTab(layout, layout.active, { ...tab, focused: next });
}

/**
 * Where `move` puts a page: a whole edge of its tab, a tab of its own,
 * another tab (beside that tab's focused pane, on its right; with `side`,
 * along that whole edge of it), or beside a pane named, on a side of it.
 */
export type MoveTo =
  | LayoutDirection
  | "new-tab"
  | { readonly tab: number; readonly side?: LayoutDirection }
  | { readonly beside: PageId; readonly side: LayoutDirection };

/** `node` along the whole `side` of tab `index` (`cameIn`), which keeps its focus. */
function atEdge(
  layout: WorkspaceLayout,
  index: number,
  side: LayoutDirection,
  node: LayoutNode,
): WorkspaceLayout {
  const tab = layout.tabs[index]!;
  const axis = axisOf(side);
  const here = asChildren(tab.root, axis);
  const root = normal({
    kind: "split",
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
  return withTab(layout, index, { ...ownOf(tab), root, focused: tab.focused });
}

/**
 * Put all of tab `from` into another: beside a pane named, on a side of
 * it, or along a whole edge of tab `to.tab`. The tab is gone; its panes
 * keep their arrangement.
 */
export function joinTab(
  layout: WorkspaceLayout,
  from: number,
  to: Required<Exclude<MoveTo, string>>,
): WorkspaceLayout {
  const tab = layout.tabs[from];
  if (tab === undefined) noTab(from);
  const ids = paneIdsOf(tab.root);
  allowed(layout, "arrange", ids);
  const target = "beside" in to ? mustTab(layout, to.beside) : to.tab;
  const into = layout.tabs[target];
  if (into === undefined) noTab(target);
  if (target === from) refuse("タブを自分自身の中には移せません。");
  const anchor = "beside" in to ? to.beside : into.focused;
  allowed(layout, "add", [anchor]);
  const without: WorkspaceLayout = {
    tabs: layout.tabs.filter((_, index) => index !== from),
    active:
      layout.active === from
        ? target - (target > from ? 1 : 0)
        : layout.active - (layout.active > from ? 1 : 0),
  };
  return "beside" in to
    ? splitWith(without, anchor, to.side, tab.root, tab.focused, {
        focus: false,
      })
    : atEdge(without, mustTab(without, anchor), to.side, tab.root);
}

/**
 * Put pane `id` (its unit) somewhere else. A move changes no focus: a tab
 * it stays in keeps the pane that had the keys, itself or another; the tab
 * it leaves gives them to a pane still there (`remove`), and the tab it
 * comes into keeps its own.
 */
export function move(
  layout: WorkspaceLayout,
  id: PageId,
  to: MoveTo,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  allowed(layout, "arrange", [id]);
  // A bound pair goes as one, as it is.
  const node = unitNode(layout.tabs[index]!.root, id)!;
  const ids = paneIdsOf(node);
  const alone = layout.tabs[index]!.root === node;
  const taken = () =>
    ids.reduce<WorkspaceLayout | undefined>(
      (left, one) => (left === undefined ? left : remove(left, one)),
      layout,
    )!;
  if (to === "new-tab") {
    if (alone) nothingThere("このペーンはすでにタブに 1 つだけです。");
    return tabWith(taken(), node, id, false);
  }
  /** Moved within its tab: the tab as it was, the keys too, its panes as `placed` has them. */
  const within = (placed: WorkspaceLayout): WorkspaceLayout =>
    tabSet(placed, index, {
      ...withoutZoom(layout.tabs[index]!),
      root: placed.tabs[index]!.root,
    });
  if (typeof to === "object" && "beside" in to) {
    // Beside another pane, on that side of it, as a new pane would be (a
    // drag's drop on its half).
    if (ids.includes(to.beside)) refuse("ペーンを自分自身の隣には移せません。");
    const target = mustTab(layout, to.beside);
    allowed(layout, "add", [to.beside]);
    const placed = splitWith(taken(), to.beside, to.side, node, id, {
      focus: false,
    });
    return target === index ? within(placed) : placed;
  }
  if (typeof to === "object") {
    if (to.tab === index)
      refuse(`このペーンはすでに${tabPlace(to.tab)} にあります。`);
    const target = layout.tabs[to.tab];
    if (target === undefined) noTab(to.tab);
    const anchor = target.focused;
    allowed(layout, "add", [anchor]);
    if (to.side !== undefined) {
      // Its own tab may go with it: the target is found again by its pane.
      const without = taken();
      return atEdge(without, mustTab(without, anchor), to.side, node);
    }
    return splitWith(taken(), anchor, "right", node, id, { focus: false });
  }
  if (alone)
    nothingThere("このペーンはタブに 1 つだけのため、移る先の端がありません。");
  // Not alone: its tab stays, at the same index.
  return within(atEdge(taken(), index, to, node));
}

/**
 * The pane `swap` exchanges `id` with when it names none (Vim's `CTRL-W x`):
 * the next one in the split that holds it, else the one before. A split's
 * child that is a split of its own is entered at its first pane.
 */
export function swapPartner(
  layout: WorkspaceLayout,
  id: PageId,
): PageId | undefined {
  const root = layout.tabs[mustTab(layout, id)]!.root;
  const parent = parentOf(root, unitNode(root, id)!);
  if (parent === undefined) return undefined;
  const at = childHolding(parent, id);
  const other =
    parent.children[at + 1] ?? (at > 0 ? parent.children[at - 1] : undefined);
  return other === undefined ? undefined : paneIdsOf(other.node)[0];
}

/**
 * Exchange two panes (tmux's `swap-pane`, Vim's `CTRL-W x`): each takes
 * the other's spot, in its tab or across tabs. In one tab the keyboard
 * stays with the page that had it; across tabs each tab's keyboard is
 * on whichever of the two is in it now. The tab on screen stays.
 */
export function swap(
  layout: WorkspaceLayout,
  id: PageId,
  other: PageId,
): WorkspaceLayout {
  if (id === other) refuse("ペーンを自分自身と入れ替えることはできません。");
  allowed(layout, "arrange", [id, other]);
  // Each side is its unit: a bound pair changes places as one.
  const a = unitNode(layout.tabs[mustTab(layout, id)]!.root, id)!;
  const b = unitNode(layout.tabs[mustTab(layout, other)]!.root, other)!;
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
  const swapped = (one: PageId): PageId =>
    one === id || (one !== other && idsA.includes(one))
      ? other
      : one === other || idsB.includes(one)
        ? id
        : one;
  const tabs = layout.tabs.map((tab) => {
    const root = normal(put(tab.root));
    const here = paneIdsOf(root);
    if (here.join() === paneIdsOf(tab.root).join()) return tab;
    const focused = here.includes(tab.focused)
      ? tab.focused
      : swapped(tab.focused);
    // The zoom stays on the spot: whichever came to it.
    const zoomed =
      tab.zoomed === undefined
        ? undefined
        : here.includes(swapped(tab.zoomed))
          ? swapped(tab.zoomed)
          : tab.zoomed;
    return {
      ...withoutZoom(tab),
      root,
      focused,
      ...(zoomed === undefined ? {} : { zoomed }),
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
  id: PageId,
  reverse: boolean,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  allowed(layout, "arrange", [id]);
  const tab = layout.tabs[index]!;
  const parent = parentOf(tab.root, unitNode(tab.root, id)!);
  if (parent === undefined)
    nothingThere("このペーンはタブに 1 つだけのため、回転できません。");
  const nodes = parent.children.map((c) => c.node);
  const turned = reverse
    ? [...nodes.slice(1), nodes[0]!]
    : [nodes[nodes.length - 1]!, ...nodes.slice(0, -1)];
  const rotated = withNodes(parent, turned);
  return withTab(layout, index, {
    ...tab,
    root: withReplaced(tab.root, (node) =>
      node === parent ? rotated : undefined,
    ),
  });
}

/**
 * Size a page, in cells of `area`: its width is set on the nearest
 * split that lays it out side by side, its height on the nearest that
 * stacks it. Its siblings in that split give or take the difference, in
 * their shares.
 */
export function resize(
  layout: WorkspaceLayout,
  id: PageId,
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
    const sized = sizeIn(root, id, axis, cells, total, area);
    if (sized === undefined)
      nothingThere(`このペーンには、${NEIGHBOURS[axis]}がありません。`);
    root = sized;
  }
  return withTab(layout, index, { ...layout.tabs[index]!, root });
}

/** The panes a pane trades its size along an axis with, as a refusal names them. */
const NEIGHBOURS: Readonly<Record<SplitAxis, string>> = {
  row: "幅をやり取りする左右の隣のペーン",
  column: "高さをやり取りする上下の隣のペーン",
};

/**
 * `node` with `id`'s nearest `axis` split ancestor sized so the child
 * holding `id` is `cells` of the split's `extent`: a child fixed along it
 * (`PaneFixed`) takes that as its size from now on; any other is weighted
 * against the children that are not fixed, which give or take the
 * difference (the fixed ones keep theirs). Undefined: no such split.
 */
function sizeIn(
  node: LayoutNode,
  id: PageId,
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
  // Deeper first: the nearest split of that axis is the one sized.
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
 * Fix pane `id`'s size, or free it (`PaneFixed`), and nothing moves:
 * fixed, it keeps its width and height as they are now (`area`'s cells in
 * its cell's pixels); freed, its split's children are weighted by the
 * sizes they have now, so it shares by the size it had.
 */
export function fixSize(
  layout: WorkspaceLayout,
  id: PageId,
  to: SwitchWord,
  area: LayoutArea,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  const node = nodeOf(layout, id);
  const on = to === "toggle" ? node.fixed === undefined : to === "on";
  if (on === (node.fixed !== undefined)) return layout;
  const tab = layout.tabs[index]!;
  if (on) {
    const cells = layOut(layout, area).find((one) => one.id === id)!;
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
  return withTab(layout, index, {
    ...tab,
    root: freed(tab.root, area.cols, area.rows),
  });
}

/**
 * The tab on screen, renamed (`pane tab rename`); an empty name gives it
 * back its focused pane's label.
 */
export function renameTab(
  layout: WorkspaceLayout,
  name: string,
): WorkspaceLayout {
  const tab = tabOnScreen(layout)!;
  const { name: _old, ...rest } = tab;
  const trimmed = name.trim();
  return withTab(
    layout,
    layout.active,
    trimmed === "" ? rest : { ...rest, name: trimmed },
  );
}

/**
 * Turn a tab's broadcast on or off (`toggle`: the other of what it is).
 * Refused, on, in a tab with no terminal: nothing there would receive.
 */
export function setBroadcast(
  layout: WorkspaceLayout,
  index: number,
  to: SwitchWord,
): WorkspaceLayout {
  const tab = layout.tabs[index];
  if (tab === undefined) noTab(index);
  const on = to === "toggle" ? tab.broadcast !== true : to === "on";
  if (on === (tab.broadcast === true)) return layout;
  const { broadcast: _was, ...rest } = tab;
  if (!on) return withTab(layout, index, rest);
  if (terminalsOf(tab).length === 0)
    refuse(
      "このタブにはターミナルがありません。ブロードキャストは、1 つのターミナルに入力した内容をタブのほかのターミナルにも送ります。",
    );
  return withTab(layout, index, { ...rest, broadcast: true });
}

/** The terminals that are the top page of a pane of `tab`, by their id (their PTY's). */
function terminalsOf(tab: LayoutTab): readonly PageId[] {
  return panesOfTab(tab)
    .filter((one) => one.of === "terminal")
    .map((one) => one.id);
}

/**
 * Each broadcasting tab's receivers: the terminals typing in any one of
 * which is written to them all. A terminal under another page (a stack)
 * and every other kind of page are in none.
 */
export function broadcastReceivers(
  layout: WorkspaceLayout,
): readonly (readonly PageId[])[] {
  return layout.tabs
    .filter((tab) => tab.broadcast === true)
    .map(terminalsOf)
    .filter((set) => set.length > 0);
}

/** Whether pane `id` receives its tab's broadcast: a terminal on top, in a broadcasting tab. */
export function receivesBroadcast(
  layout: WorkspaceLayout,
  id: PageId,
): boolean {
  return broadcastReceivers(layout).some((set) => set.includes(id));
}

/**
 * A view shows another page of its kind (a browser view, another of the
 * Workspace's web tabs), and draws it: it is given it last. Refused for
 * every pane that is not a view (`VIEWS`): its page is never replaced.
 */
export function showInView(
  layout: WorkspaceLayout,
  id: PageId,
  page: PageName,
): WorkspaceLayout {
  allowed(layout, "switch", [id]);
  const node = nodeOf(layout, id);
  if (!VIEWS[node.of])
    refuse(
      `${pageKindWords(node.of)}のペーンは自分のページだけを表示します。別のものには替えられません。`,
    );
  const { under, fixed } = node;
  return replaced(layout, id, {
    ...leaf(pageRef(id, node.of, page)),
    ...(under === undefined ? {} : { under }),
    ...(fixed === undefined ? {} : { fixed }),
    given: highestGiven(layout) + 1,
  });
}
