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
 * it (`renderings`).
 *
 * A pane holds a stack of pages and shows the top one (`push`, `pop`;
 * the leaf is its top, `under` what it covers): `devhub <file>` typed in a
 * terminal puts an Editor window over that terminal, and closing the
 * window shows the terminal again. The pane is named by what it shows:
 * its id is its top's.
 */

import { Refusal } from "./refusal.js";

/** What can be a page, by kind. */
export const PAGE_KINDS = [
  "terminal",
  "agent",
  "editor",
  "browser",
  "page",
  "group",
  "board",
] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

/** A kind of page, as a refusal names it. */
const KIND_WORDS: Readonly<Record<PageKind, string>> = {
  terminal: "ターミナル",
  agent: "エージェント",
  editor: "エディタ",
  browser: "ブラウザ",
  page: "ページ",
  group: "グループ",
  board: "ボード",
};

/** A kind of page in words (`ターミナル`); one DevHub does not know, as it came. */
export function pageKindWords(of: string): string {
  return (KIND_WORDS as Readonly<Record<string, string>>)[of] ?? of;
}

/**
 * Whether a kind's page is owned by its pane: closing the pane ends
 * it, and it is never shown twice. Shared: it lives in its Workspace,
 * closing its last pane leaves it alive, and closing the thing removes
 * every pane of it.
 */
export const OWNED: Readonly<Record<PageKind, boolean>> = {
  terminal: true,
  agent: true,
  editor: true,
  browser: false,
  page: false,
  group: false,
  board: false,
};

/**
 * Whether a kind's pane is a view: a page of its own that holds the
 * Workspace's shared pages of its kind in a strip inside it and shows one
 * of them (a browser view and its web tabs), the leaf's `page` saying
 * which. Which one it shows is the view's own content, as a browser's tab
 * is: a view shows another (`retarget`) — the strip pressed, a page
 * brought forward in it, the one it showed closed — and stays the same
 * pane. No other pane ever shows another page: a page mounted in a pane
 * is never replaced (`docs/decisions/layout.md`, "A pane's page is never
 * replaced"); what is shown anew gets a pane of its own.
 */
export const VIEWS: Readonly<Record<PageKind, boolean>> = {
  terminal: false,
  agent: false,
  editor: false,
  browser: true,
  page: false,
  group: false,
  board: false,
};

/**
 * A page in a pane: the id it is held by, its kind, and the page itself
 * when that is not this id (an Agent's id, a browser tab's, an extension's
 * page's).
 */
export interface PageRef {
  readonly id: string;
  readonly of: PageKind;
  readonly page?: string;
}

/** Which way a pane is from another, or which edge a pane goes to. */
export type LayoutDirection = "left" | "right" | "up" | "down";

/** A direction, as a refusal says it. */
const DIRECTION_WORDS: Readonly<Record<LayoutDirection, string>> = {
  left: "左",
  right: "右",
  up: "上",
  down: "下",
};

export type LayoutNode =
  | {
      readonly kind: "pane";
      readonly id: string;
      readonly of: PageKind;
      /**
       * What it shows, when that is not its own id (an Agent's id, a
       * browser tab's, a page's; absent for a terminal, whose PTY has its
       * id, and an Editor window, which is its id).
       */
      readonly page?: string;
      /**
       * When it was last given its page's rendering, as a count: of the
       * panes showing one page, the one given it last renders it.
       */
      readonly given?: number;
      /**
       * What it was opened over, the one shown before it last: the pane
       * holds a stack and shows its top (`push`). Each is kept alive under
       * it and comes back when what covers it ends (`pop`).
       */
      readonly under?: readonly PageRef[];
      /**
       * A pane placed along its tab's edge (the file tree): never a
       * split's target, neither divided nor stacked on (`splitPlace`).
       */
      readonly side?: true;
      /** Its size, kept whatever becomes of the panes around it (`PaneFixed`). */
      readonly fixed?: PaneFixed;
    }
  | {
      readonly kind: "split";
      readonly axis: "row" | "column";
      readonly children: readonly LayoutChild[];
      /**
       * Its two panes are bound: one unit that lives and moves together
       * (`unitOf`). Only on a split of exactly two panes.
       */
      readonly bound?: true;
    };

/**
 * A pane's fixed size (`pane fix`, Vim's 'winfixwidth' and
 * 'winfixheight'), in CSS pixels: its width while it is in a row split,
 * its height in a column split. It is kept whatever becomes of the other
 * panes — made, closed, resized, the tab evened, the window resized — and
 * changes only when the pane itself is resized: `pane resize` aimed at it,
 * or a border of it dragged (`divide`). A split's other children share
 * what it leaves (`splitShares`). Only a pane has one: a split inside a
 * split is never fixed, whatever its panes are.
 */
export interface PaneFixed {
  readonly width?: number;
  readonly height?: number;
}

/** The fixed size of `node` along a split of `axis`, in pixels, if it has one. */
function fixedAlong(
  node: LayoutNode,
  axis: "row" | "column",
): number | undefined {
  return node.kind === "pane"
    ? node.fixed?.[axis === "row" ? "width" : "height"]
    : undefined;
}

export interface LayoutChild {
  readonly node: LayoutNode;
  /** Its share of the split, over the sum of its siblings' (> 0). */
  readonly weight: number;
}

export interface LayoutTab {
  readonly root: LayoutNode;
  /** The name the person gave it (`pane tab rename`); absent: its focused pane's label. */
  readonly name?: string;
  /** The pane with the keyboard in this tab. */
  readonly focused: string;
  /** The pane that had it before (`pane focus back`, Vim's `CTRL-W p`). */
  readonly previous?: string;
  /** The pane that fills the tab for now (`pane zoom`), if one does. */
  readonly zoomed?: string;
  /**
   * Its panes and their arrangement do not change, it is never closed
   * and keeps its position (`allowed`); a pane asked for in it is made in
   * an ordinary tab (`landing`). The keyboard, the shares and the zoom
   * still move, and a page still opens over a pane.
   */
  readonly locked?: true;
  /**
   * What the person types in one of its terminals goes to all of them
   * (`pane broadcast`, tmux's synchronize-panes): the terminals that are
   * the top page of a pane of this tab (`broadcastReceivers`). Of this run
   * only: a layout read back (`readLayout`) has it nowhere.
   */
  readonly broadcast?: true;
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
  /**
   * The fewest columns a split to the left or right may leave a pane with
   * before it stacks instead (`splitPlace`): `PANE_LEAST_WIDTH` in the
   * cells of the page's font. Absent until a page has measured: none.
   */
  readonly least?: { readonly cols: number };
  /**
   * A cell's size in CSS pixels, in the page's font: what a fixed size
   * (`PaneFixed`, pixels) is in cells. Absent until a page has measured:
   * `DEFAULT_CELL`.
   */
  readonly cell?: { readonly width: number; readonly height: number };
}

/**
 * The narrowest pane a split to the left or right leaves, in CSS pixels:
 * the design language's "a split that would leave a pane under 240 wide
 * stacks under the pane instead" (`docs/design-language.md`). Nothing
 * bounds a pane's height: a split up or down is made as asked.
 */
export const PANE_LEAST_WIDTH = 240;

/** Until a page has measured one: what a terminal's area is taken to be. */
export const DEFAULT_AREA: LayoutArea = { cols: 160, rows: 48 };

/** Until a page has measured one: what a cell is taken to be, in pixels. */
export const DEFAULT_CELL = { width: 8, height: 16 } as const;

/** A cell's pixels along a split of `axis`. */
function cellAlong(area: LayoutArea, axis: "row" | "column"): number {
  const cell = area.cell ?? DEFAULT_CELL;
  return axis === "row" ? cell.width : cell.height;
}

/** The least a pane not fixed keeps along a split of `axis`, in cells (`splitShares`). */
function leastAlong(area: LayoutArea, axis: "row" | "column"): number {
  return axis === "row" ? (area.least?.cols ?? 1) : 1;
}

/** Where a pane is, in cells of its tab, as if nothing were zoomed. */
export interface PaneCells {
  readonly id: string;
  /** Its tab, by index. */
  readonly tab: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** An operation that cannot be done, in words for the person (`Refusal`). */
export class LayoutRefusal extends Refusal {}

/**
 * A locked tab's refusal. A key the person pressed is answered by the
 * tab's lock mark instead of these words; where the command was typed
 * (a `:` line, the CLI) the words are the answer.
 */
export class LockedRefusal extends LayoutRefusal {}

function refuse(text: string): never {
  throw new LayoutRefusal(text);
}

// --- what a node says may not change ---------------------------------------
//
// Two facts, each said once on a node and asked here by every operation:
// a tab that is `locked`, and a split whose two panes are `bound`.

/** What an operation does to the tree, as the constraints read it. */
export type TreeAct =
  | "add"
  | "close"
  | "arrange"
  | "detach"
  | "switch"
  | "tab-move";

/** Why a locked tab refuses each, as the person reads it. */
const LOCKED: Readonly<Record<TreeAct, string>> = {
  add: "このタブは固定されているため、ペーンを加えられません。",
  close: "このタブは固定されているため、ペーンを閉じられません。",
  arrange: "このタブは固定されているため、ペーンを並べ替えられません。",
  detach: "このタブは固定されているため、ページを別のペーンに切り離せません。",
  switch: "このタブは固定されているため、ペーンに映すものを替えられません。",
  "tab-move": "固定されたタブの位置は変えられません。",
};

/**
 * Refuse `act` on a pane of a locked tab (`panes`): the tab's panes and
 * their arrangement are fixed, and it is never closed. The tabs beside it
 * are ordinary. (A pane the person asks for in it with their own hand is
 * refused like the rest; one asked for on another's behalf is made in an
 * ordinary tab: `landing`.)
 */
export function allowed(
  layout: WorkspaceLayout | undefined,
  act: TreeAct,
  panes: readonly string[] = [],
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
export function landing(
  layout: WorkspaceLayout,
  id: string,
): string | undefined {
  const from = tabOf(layout, id);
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

/**
 * The layout with its locked tab, first, holding exactly `pages`, side by
 * side: made when there is none (what was on screen stays on screen), and
 * a pane of it whose page is another now showing that one, at its id.
 * The caller sees that neither page is shown elsewhere.
 */
export function lockedPair(
  layout: WorkspaceLayout | undefined,
  pages: readonly [
    { readonly of: PageKind; readonly page?: string },
    { readonly of: PageKind; readonly page?: string },
  ],
  mint: () => string,
  /** What the tab is called. */
  name?: string,
): WorkspaceLayout {
  const found = layout?.tabs.findIndex((tab) => tab.locked === true) ?? -1;
  // One that does not hold two panes (a file written by hand) is made again.
  const whole =
    layout !== undefined &&
    found >= 0 &&
    paneIdsOf(layout.tabs[found]!.root).length === 2;
  if (layout !== undefined && found >= 0 && !whole)
    return lockedPair(withoutLocked(layout), pages, mint, name);
  const index = found;
  if (layout === undefined || index < 0) {
    const [left, right] = pages.map((one) => leaf({ id: mint(), ...one }));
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
  const held = leaves({ tabs: [tab], active: 0 });
  let next = layout;
  held.forEach((pane, at) => {
    const want = pages[at];
    if (want === undefined) return;
    const base = pane.under?.[0] ?? pane;
    if (base.of === want.of && base.page === want.page) return;
    // A pane's page is never replaced: the page it is for now is a new
    // pane in its place (`replaced` hands it the keys, if it had them).
    next = replaced(next, pane.id, leaf({ id: mint(), ...want }));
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
    active: Math.min(Math.max(0, layout.active - before), tabs.length - 1),
  };
}

/** Whether the tab pane `id` is in is locked. */
export function lockedAt(layout: WorkspaceLayout, id: string): boolean {
  const tab = tabOf(layout, id);
  return tab !== undefined && layout.tabs[tab]!.locked === true;
}

/** The node an operation on pane `id` acts on: its bound pair, else itself. */
function unitNode(root: LayoutNode, id: string): LayoutNode | undefined {
  if (root.kind === "pane") return root.id === id ? root : undefined;
  if (
    root.bound === true &&
    root.children.some((c) => c.node.kind === "pane" && c.node.id === id)
  )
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
export function unitOf(layout: WorkspaceLayout, id: string): readonly string[] {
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
 * when there is none yet. How an owned page with no pane is taken in.
 */
export function putInNewTab(
  layout: WorkspaceLayout | undefined,
  page: PageRef,
  focus: boolean,
): WorkspaceLayout {
  return layout === undefined ? single(page) : newTab(layout, page, focus);
}

/** The page a pane's entry holds: the one it names, else its own id. */
export function pageOf(page: PageRef): string {
  return page.page ?? page.id;
}

/**
 * A page's key among the pages Agents are acting on (`AppModel.touchPage`):
 * its kind and its id.
 */
export function pageTouchKey(of: PageKind, page: string): string {
  return `${of}:${page}`;
}

/** A pane's node. */
export type PaneNode = Extract<LayoutNode, { readonly kind: "pane" }>;

/** Every page of the layout, whole, every tab's. */
export function leaves(layout: WorkspaceLayout): readonly PaneNode[] {
  const out: PaneNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.kind === "pane") out.push(node);
    else for (const child of node.children) walk(child.node);
  };
  for (const tab of layout.tabs) walk(tab.root);
  return out;
}

/** The panes showing a page of a kind, every tab's. */
export function panesShowing(
  layout: WorkspaceLayout,
  of: PageKind,
  page: string,
): readonly string[] {
  return leaves(layout)
    .filter((one) => one.of === of && pageOf(one) === page)
    .map((one) => one.id);
}

/**
 * The node a new page is placed as: refused when its id is there
 * already, or when its kind's page is owned by its pane and shown
 * already; given the rendering when its page is shown elsewhere.
 */
function newLeaf(layout: WorkspaceLayout, page: PageRef): PaneNode {
  if (tabOf(layout, page.id) !== undefined)
    refuse(`ペーン ${page.id} はすでにあります。`);
  const beneath = covered(layout).find(
    (one) =>
      one.ref.id === page.id ||
      (OWNED[page.of] &&
        one.ref.of === page.of &&
        pageOf(one.ref) === pageOf(page)),
  );
  if (beneath !== undefined)
    refuse(
      `${KIND_WORDS[page.of]} ${pageOf(page)} はすでにペーン ${beneath.top} の下にあります。`,
    );
  const elsewhere = panesShowing(layout, page.of, pageOf(page));
  if (elsewhere.length === 0) return leaf(page);
  if (OWNED[page.of])
    refuse(
      `${KIND_WORDS[page.of]} ${pageOf(page)} はすでにペーン ${elsewhere[0]!} に表示されています。同じものを 2 か所には表示しません。`,
    );
  return { ...leaf(page), given: highestGiven(layout) + 1 };
}

function highestGiven(layout: WorkspaceLayout): number {
  return leaves(layout).reduce(
    (last, one) => Math.max(last, one.given ?? 0),
    0,
  );
}

/** The node of a page of the layout. */
function nodeOf(layout: WorkspaceLayout, id: string): PaneNode {
  const find = (node: LayoutNode): PaneNode | undefined =>
    node.kind === "pane"
      ? node.id === id
        ? node
        : undefined
      : node.children.reduce<PaneNode | undefined>(
          (found, child) => found ?? find(child.node),
          undefined,
        );
  for (const tab of layout.tabs) {
    const found = find(tab.root);
    if (found !== undefined) return found;
  }
  return refuse(`ペーン ${id} はありません。`);
}

/** Everything a pane covers, with the pane that covers it, every tab's. */
export function covered(
  layout: WorkspaceLayout,
): readonly { readonly ref: PageRef; readonly top: string }[] {
  return leaves(layout).flatMap((one) =>
    (one.under ?? []).map((ref) => ({ ref, top: one.id })),
  );
}

/**
 * The pane that holds a page of a kind: the one showing it, or the one
 * it is under. Undefined: no pane holds it. (Of a page its panes do
 * not own, the first pane showing it.)
 */
export function holderOf(
  layout: WorkspaceLayout,
  of: PageKind,
  page: string,
): string | undefined {
  return (
    panesShowing(layout, of, page)[0] ??
    covered(layout).find((one) => one.ref.of === of && pageOf(one.ref) === page)
      ?.top
  );
}

/** A tab with one of its panes replaced by another node. */
function replaced(
  layout: WorkspaceLayout,
  id: string,
  by: PaneNode,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  const swap = (node: LayoutNode): LayoutNode =>
    node.kind === "pane"
      ? node.id === id
        ? by
        : node
      : {
          ...node,
          children: node.children.map((child) => ({
            ...child,
            node: swap(child.node),
          })),
        };
  const named = (one: string) => (one === id ? by.id : one);
  // Not `withTab`: the keyboard did not move, the pane it is on was renamed.
  const next: LayoutTab = {
    ...tab,
    root: swap(tab.root),
    focused: named(tab.focused),
    ...(tab.previous === undefined ? {} : { previous: named(tab.previous) }),
    ...(tab.zoomed === undefined ? {} : { zoomed: named(tab.zoomed) }),
  };
  return {
    ...layout,
    tabs: layout.tabs.map((one, i) => (i === index ? next : one)),
  };
}

/**
 * Put a new page over pane `onto`: the pane shows it, and what it
 * showed stays under it. The keyboard, the zoom and the tab's memory of
 * the pane follow the pane.
 */
export function push(
  layout: WorkspaceLayout,
  onto: string,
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
  id: string,
): WorkspaceLayout | undefined {
  if (tabOf(layout, id) === undefined) return layout;
  const under = nodeOf(layout, id).under ?? [];
  const back = under.at(-1);
  if (back === undefined) {
    allowed(layout, "close", [id]);
    return remove(layout, id);
  }
  const rest = under.slice(0, -1);
  const shownElsewhere =
    !OWNED[back.of] && panesShowing(layout, back.of, pageOf(back)).length > 0;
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
export function detach(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  allowed(layout, "detach", [id]);
  const node = nodeOf(layout, id);
  const back = node.under?.at(-1);
  if (back === undefined)
    refuse(`ペーン ${id} は何にも重なっていないため、切り離せません。`);
  const beneath = pop(layout, id)!;
  const { under: _under, ...alone } = node;
  return splitWith(beneath, back.id, "right", alone, alone.id, { focus: true });
}

/** A covered page taken from under its pane: its page is gone. */
export function uncover(layout: WorkspaceLayout, id: string): WorkspaceLayout {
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

/** Every page of a node, left to right, top to bottom. */
export function paneIdsOf(node: LayoutNode): readonly string[] {
  return node.kind === "pane"
    ? [node.id]
    : node.children.flatMap((child) => paneIdsOf(child.node));
}

/** Every page of the layout, with its tab's index. */
export function panesIn(
  layout: WorkspaceLayout,
): readonly { readonly id: string; readonly tab: number }[] {
  return layout.tabs.flatMap((tab, index) =>
    paneIdsOf(tab.root).map((id) => ({ id, tab: index })),
  );
}

/** The tab a page is in, by index; undefined when it is in none. */
export function tabOf(layout: WorkspaceLayout, id: string): number | undefined {
  const index = layout.tabs.findIndex((tab) =>
    paneIdsOf(tab.root).includes(id),
  );
  return index < 0 ? undefined : index;
}

function mustTab(layout: WorkspaceLayout, id: string): number {
  const tab = tabOf(layout, id);
  if (tab === undefined) refuse(`ペーン ${id} はありません。`);
  return tab;
}

/** Splits flattened and single children lifted: the one spelling of a node. */
function normal(node: LayoutNode): LayoutNode {
  if (node.kind === "pane") return node;
  const children: LayoutChild[] = [];
  for (const child of node.children) {
    const inner = normal(child.node);
    if (inner.kind === "split" && inner.axis === node.axis && !inner.bound) {
      const total = sum(inner.children);
      for (const grand of inner.children)
        children.push({
          node: grand.node,
          weight: (child.weight * grand.weight) / total,
        });
    } else children.push({ node: inner, weight: child.weight });
  }
  if (children.length === 1) return children[0]!.node;
  // A bond holds between two panes: one gone, or another inside, and it is
  // an ordinary split.
  const bound =
    node.bound === true &&
    children.length === 2 &&
    children.every((child) => child.node.kind === "pane");
  return {
    kind: "split",
    axis: node.axis,
    children,
    ...(bound ? { bound: true as const } : {}),
  };
}

function sum(children: readonly LayoutChild[]): number {
  return children.reduce((total, child) => total + child.weight, 0);
}

/**
 * The layout with tab `index` replaced. Whenever the keyboard moves within
 * the tab, the pane that had it is remembered as its `previous`; a
 * `previous` that is gone from the tab, or is the focused one, is dropped.
 */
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
  return {
    ...layout,
    tabs: layout.tabs.map((one, i) => (i === index ? next : one)),
  };
}

function axisOf(direction: LayoutDirection): "row" | "column" {
  return direction === "left" || direction === "right" ? "row" : "column";
}

function before(direction: LayoutDirection): boolean {
  return direction === "left" || direction === "up";
}

/**
 * A new page along the whole `side` of the tab of `of` (the file tree),
 * `cells` of `area` across, marked `side` (`splitPlace`); a pane asked
 * for in a locked tab lands as `split`'s does (`landing`).
 *
 * It comes fixed at that size across the edge (`PaneFixed`): the tab's
 * panes give it its room in proportion, and get it back the same way when
 * it goes, so showing and hiding it leaves the tab exactly as it was; and
 * nothing done to the other panes changes its size. (Made beside a pane
 * and then moved to the edge, it took its room from that pane alone and
 * gave it back to all: each show and hide shrank that pane.) Its weight,
 * `cells` of `extent` beside the tab's own, is what it shares by once it
 * is no longer fixed.
 */
export function edgeSplit(
  layout: WorkspaceLayout,
  of: string,
  side: LayoutDirection,
  page: PageRef,
  options: { readonly cells: number; readonly focus: boolean },
  area: LayoutArea,
): WorkspaceLayout {
  const at = landing(layout, of);
  if (at === undefined) return newTab(layout, page, options.focus);
  const index = mustTab(layout, at);
  const tab = layout.tabs[index]!;
  const axis = axisOf(side);
  const extent = axis === "row" ? area.cols : area.rows;
  const cells = Math.min(Math.max(1, options.cells), Math.max(1, extent - 1));
  const added: PaneNode = {
    ...newLeaf(layout, page),
    side: true,
    fixed: {
      [axis === "row" ? "width" : "height"]: cells * cellAlong(area, axis),
    },
  };
  const root = tab.root;
  const others: readonly LayoutChild[] =
    root.kind === "split" && root.axis === axis && root.bound !== true
      ? root.children
      : [{ node: root, weight: 1 }];
  // Its share, weight over the sum, is `cells` of `extent`.
  const edge: LayoutChild = {
    node: added,
    weight: (sum(others) * cells) / Math.max(1, extent - cells),
  };
  return withTab(layout, index, {
    ...ownOf(tab),
    root: {
      kind: "split",
      axis,
      children: before(side) ? [edge, ...others] : [...others, edge],
    },
    focused: options.focus ? added.id : tab.focused,
  });
}

/**
 * Where a split asked beside `of` is made — the one rule, for every split
 * by a key, a line, the CLI or an open that names no size:
 *
 * - a split to the left or right that would leave a pane under the area's
 *   least width (`LayoutArea.least`) is stacked under its pane instead;
 * - every other split is made as asked, however small its panes come out:
 *   nothing is moved to another pane and nothing is refused.
 *
 * A pane along its tab's edge (`side`: the file tree) is never a split's
 * target: a split asked from it is made beside the tab's pane with the
 * most room along the asked axis, or beside it when the tab has no other.
 */
export function splitPlace(
  layout: WorkspaceLayout,
  of: string,
  direction: LayoutDirection,
  share: number,
  area: LayoutArea,
): { readonly of: string; readonly direction: LayoutDirection } {
  const cells = layOut(layout, area);
  const from = cells.find((one) => one.id === of);
  if (from === undefined) return { of, direction };
  const axis = axisOf(direction);
  const sides = new Set(
    leaves(layout)
      .filter((one) => one.side === true)
      .map((one) => one.id),
  );
  const extent = (pane: PaneCells) =>
    axis === "row" ? pane.width : pane.height;
  const target = sides.has(of)
    ? (cells
        .filter((one) => one.tab === from.tab && !sides.has(one.id))
        .sort((a, b) => extent(b) - extent(a))[0] ?? from)
    : from;
  const least = area.least;
  if (
    least !== undefined &&
    axis === "row" &&
    Math.floor(target.width * Math.min(share, 1 - share)) < least.cols
  )
    return { of: target.id, direction: "down" };
  return { of: target.id, direction };
}

/**
 * A new page beside `of`, in `direction` of it, taking `share` (0–1) of
 * the space `of` had (half when absent). Focused when `focus`.
 */
export function split(
  layout: WorkspaceLayout,
  of: string,
  direction: LayoutDirection,
  page: PageRef,
  options: {
    readonly share?: number;
    readonly focus: boolean;
    /** The new pane and `of` are bound (`unitOf`). */
    readonly bound?: boolean;
  },
): WorkspaceLayout {
  const at = landing(layout, of);
  if (at !== of && options.bound === true)
    refuse("固定されたタブのペーンには、別のペーンを結べません。");
  if (at === undefined) return newTab(layout, page, options.focus);
  if (options.bound === true && unitOf(layout, of).length > 1)
    refuse(`ペーン ${of} はすでに別のペーンと結ばれています。`);
  const added = newLeaf(layout, page);
  const made = splitWith(layout, at, direction, added, added.id, options);
  // Made in another tab and given the keys: that tab is the one on screen.
  return at !== of && options.focus
    ? { ...made, active: tabOf(made, added.id)! }
    : made;
}

/**
 * `split` with a node made already: a new one, or one moved as it was (a
 * pane, or a bound pair). Beside `of`'s unit — a split asked from a member
 * of a pair lands beside the pair — unless the two are being bound.
 */
function splitWith(
  layout: WorkspaceLayout,
  of: string,
  direction: LayoutDirection,
  added: LayoutNode,
  id: string,
  options: {
    readonly share?: number;
    readonly focus: boolean;
    readonly bound?: boolean;
  },
): WorkspaceLayout {
  const index = mustTab(layout, of);
  const tab = layout.tabs[index]!;
  const share = Math.min(0.95, Math.max(0.05, options.share ?? 0.5));
  const axis = axisOf(direction);
  const bind = options.bound === true;
  const target = bind ? nodeOf(layout, of) : unitNode(tab.root, of)!;
  const placed = (node: LayoutNode): LayoutNode => {
    if (node === target) {
      const pair: LayoutChild[] = [
        { node, weight: 1 - share },
        { node: added, weight: share },
      ];
      return {
        kind: "split",
        axis,
        children: before(direction) ? pair.reverse() : pair,
        ...(bind ? { bound: true as const } : {}),
      };
    }
    if (node.kind === "pane") return node;
    if (node.axis === axis && !bind && node.bound !== true) {
      const at = node.children.findIndex((child) => child.node === target);
      if (at >= 0) {
        const old = node.children[at]!;
        const kept = { node: old.node, weight: old.weight * (1 - share) };
        const beside = { node: added, weight: old.weight * share };
        const children = [...node.children];
        children.splice(
          at,
          1,
          ...(before(direction) ? [beside, kept] : [kept, beside]),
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
    ...ownOf(tab),
    root,
    focused: options.focus ? id : tab.focused,
  };
  return withTab(layout, index, next);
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
  focused: string,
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
  id: string,
): WorkspaceLayout | undefined {
  const index = tabOf(layout, id);
  if (index === undefined) return layout;
  const tab = layout.tabs[index]!;
  const taken = (node: LayoutNode): LayoutNode | undefined => {
    if (node.kind === "pane") return node.id === id ? undefined : node;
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
    refuse(`タブ ${String(active + 1)} はありません。`);
  return { ...layout, active };
}

/** Move the tab on screen to index `to`. */
export function moveTab(layout: WorkspaceLayout, to: number): WorkspaceLayout {
  if (
    layout.tabs[layout.active]?.locked === true ||
    layout.tabs[to]?.locked === true
  )
    throw new LockedRefusal(LOCKED["tab-move"]);
  if (to < 0 || to >= layout.tabs.length)
    refuse(
      `タブ ${String(to + 1)} はありません。タブは ${String(layout.tabs.length)} 個です。`,
    );
  const tabs = [...layout.tabs];
  const [moved] = tabs.splice(layout.active, 1);
  tabs.splice(to, 0, moved!);
  return { tabs, active: to };
}

/** The tab as it is, but zoomed on nothing. */
function withoutZoom(tab: LayoutTab): LayoutTab {
  const { zoomed: _zoomed, ...rest } = tab;
  return rest;
}

/** Show the page's tab and give it the keyboard; a zoom on another ends. */
export function focus(layout: WorkspaceLayout, id: string): WorkspaceLayout {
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
export function zoom(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const index = mustTab(layout, id);
  const tab = layout.tabs[index]!;
  if (tab.zoomed === id) return withTab(layout, index, withoutZoom(tab));
  if (tab.root.kind === "pane")
    refuse("このペーンはタブに 1 つだけで、すでにタブ全体を占めています。");
  return withTab(layout, index, { ...tab, focused: id, zoomed: id });
}

/** Every pane of the tab on screen at the same share of its split. */
export function equalize(layout: WorkspaceLayout): WorkspaceLayout {
  const even = (node: LayoutNode): LayoutNode =>
    node.kind === "pane"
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
 * indices from the tab's root) shared out as `sizes`, one per child, in
 * the pixels the page drew while the pointer moved. A child fixed along
 * the split (`PaneFixed`) keeps its size from now on; the others share by
 * them as weights.
 */
export function divide(
  layout: WorkspaceLayout,
  tab: number,
  path: readonly number[],
  sizes: readonly number[],
): WorkspaceLayout {
  const at = layout.tabs[tab];
  if (at === undefined) refuse(`タブ ${String(tab + 1)} はありません。`);
  const weigh = (node: LayoutNode, rest: readonly number[]): LayoutNode => {
    if (node.kind === "pane")
      refuse("境界をドラッグしている間にレイアウトが変わりました。");
    if (rest.length === 0) {
      if (
        sizes.length !== node.children.length ||
        !sizes.every((w) => Number.isFinite(w) && w > 0)
      )
        refuse("境界をドラッグしている間にレイアウトが変わりました。");
      return {
        ...node,
        children: node.children.map((child, i) =>
          fixedAlong(child.node, node.axis) === undefined
            ? { node: child.node, weight: sizes[i]! }
            : {
                ...child,
                node: withFixed(child.node, node.axis, sizes[i]!),
              },
        ),
      };
    }
    const [first, ...more] = rest;
    const child = node.children[first!];
    if (child === undefined)
      refuse("境界をドラッグしている間にレイアウトが変わりました。");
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
export function layOut(
  layout: WorkspaceLayout,
  area: LayoutArea,
): readonly PaneCells[] {
  return layout.tabs.flatMap((tab, index) =>
    paneNode(tab.root, index, 0, 0, area.cols, area.rows, area),
  );
}

/**
 * How a split's `length` is shared among its children, as fractions
 * summing to 1: the one rule both placements read (`layOut` in cells,
 * `layOutPixels` in pixels), and `pane resize`. `cell` is the pixels of
 * one unit of `length` along the split (1 for pixels), `least` the least
 * a child that is not fixed keeps, in those units.
 *
 * A child fixed along the split (`PaneFixed`) takes its size; the others
 * share the rest by their weights. The edges, one rule: when the others
 * would be left under `least` each, the fixed children give way, in
 * proportion to their sizes, until they are not (the sizes are kept, and
 * come back with the room); a split whose children are all fixed, or none,
 * or that is shorter than `least` for each child not fixed, is shared by
 * the weights alone.
 */
export function splitShares(
  node: Extract<LayoutNode, { readonly kind: "split" }>,
  length: number,
  cell: number,
  least: number,
): number[] {
  const children = node.children;
  const byWeight = () => {
    const whole = sum(children);
    return children.map((child) => child.weight / whole);
  };
  const fixed = children.map((child) => {
    const pixels = fixedAlong(child.node, node.axis);
    return pixels === undefined ? undefined : pixels / cell;
  });
  const free = children.filter((_, i) => fixed[i] === undefined);
  if (length <= 0 || free.length === 0 || free.length === children.length)
    return byWeight();
  const room = length - least * free.length;
  if (room <= 0) return byWeight();
  const asked = fixed.reduce<number>((total, one) => total + (one ?? 0), 0);
  const give = asked > room ? room / asked : 1;
  const rest = length - asked * give;
  const freeWhole = sum(free);
  return children.map((child, i) => {
    const own = fixed[i];
    return own === undefined
      ? ((child.weight / freeWhole) * rest) / length
      : (own * give) / length;
  });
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

/** The cells of each of a split's children along it, out of `length` (`splitShares`). */
function splitCells(
  node: Extract<LayoutNode, { readonly kind: "split" }>,
  length: number,
  area: LayoutArea,
): number[] {
  return extents(
    splitShares(
      node,
      length,
      cellAlong(area, node.axis),
      leastAlong(area, node.axis),
    ),
    length,
  );
}

function paneNode(
  node: LayoutNode,
  tab: number,
  left: number,
  top: number,
  width: number,
  height: number,
  area: LayoutArea,
): PaneCells[] {
  if (node.kind === "pane")
    return [{ id: node.id, tab, left, top, width, height }];
  const row = node.axis === "row";
  const sizes = splitCells(node, row ? width : height, area);
  let offset = 0;
  return node.children.flatMap((child, i) => {
    const size = sizes[i]!;
    const placed = row
      ? paneNode(child.node, tab, left + offset, top, size, height, area)
      : paneNode(child.node, tab, left, top + offset, width, size, area);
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
  const panes = layOut(layout, area).filter((one) => one.tab === layout.active);
  const from = panes.find((one) => one.id === tab.focused);
  if (from === undefined) return undefined;
  const across = axisOf(direction) === "row";
  // The line through the middle of the focused pane, across the way it goes.
  const middle = across
    ? from.top + from.height / 2
    : from.left + from.width / 2;
  const candidates = panes.filter((one) => {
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
    refuse(
      "タブがズームされているため、画面のペーンの隣にペーンはありません。",
    );
  const next = neighbour(layout, direction, area);
  if (next === undefined)
    refuse(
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
  | { readonly beside: string; readonly side: LayoutDirection };

/** `node` along the whole `side` of tab `index`, which keeps its focus. */
function atEdge(
  layout: WorkspaceLayout,
  index: number,
  side: LayoutDirection,
  node: LayoutNode,
): WorkspaceLayout {
  const tab = layout.tabs[index]!;
  const edge: LayoutChild[] = [
    { node: tab.root, weight: 1 },
    {
      node,
      weight: paneIdsOf(node).length / paneIdsOf(tab.root).length,
    },
  ];
  const root = normal({
    kind: "split",
    axis: axisOf(side),
    children: before(side) ? edge.reverse() : edge,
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
  to:
    | { readonly tab: number; readonly side: LayoutDirection }
    | { readonly beside: string; readonly side: LayoutDirection },
): WorkspaceLayout {
  const tab = layout.tabs[from];
  if (tab === undefined) refuse(`タブ ${String(from + 1)} はありません。`);
  const ids = paneIdsOf(tab.root);
  allowed(layout, "arrange", ids);
  const target = "beside" in to ? mustTab(layout, to.beside) : to.tab;
  const into = layout.tabs[target];
  if (into === undefined) refuse(`タブ ${String(target + 1)} はありません。`);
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

export function move(
  layout: WorkspaceLayout,
  id: string,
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
    if (alone) refuse("このペーンはすでにタブに 1 つだけです。");
    return tabWith(taken(), node, id, false);
  }
  if (typeof to === "object" && "beside" in to) {
    // Beside another pane, on that side of it: the other pane's place is
    // split, as a new pane's would be (a drag's drop on its half).
    if (ids.includes(to.beside)) refuse("ペーンを自分自身の隣には移せません。");
    mustTab(layout, to.beside);
    allowed(layout, "add", [to.beside]);
    return splitWith(taken(), to.beside, to.side, node, id, { focus: false });
  }
  if (typeof to === "object") {
    if (to.tab === index)
      refuse(`このペーンはすでにタブ ${String(to.tab + 1)} にあります。`);
    const target = layout.tabs[to.tab];
    if (target === undefined)
      refuse(`タブ ${String(to.tab + 1)} はありません。`);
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
    refuse("このペーンはタブに 1 つだけのため、移る先の端がありません。");
  // Not alone: its tab stays, at the same index.
  const placed = atEdge(taken(), index, to, node);
  return withTab(placed, index, {
    ...placed.tabs[index]!,
    focused: layout.tabs[index]!.focused,
  });
}

/**
 * The pane `swap` exchanges `id` with when it names none (Vim's `CTRL-W x`):
 * the next one in the split that holds it, else the one before. A split's
 * child that is a split of its own is entered at its first pane.
 */
export function swapPartner(
  layout: WorkspaceLayout,
  id: string,
): string | undefined {
  const root = layout.tabs[mustTab(layout, id)]!.root;
  const parent = parentOf(root, unitNode(root, id)!);
  if (parent === undefined) return undefined;
  const at = parent.children.findIndex((child) =>
    paneIdsOf(child.node).includes(id),
  );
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
  id: string,
  other: string,
): WorkspaceLayout {
  if (id === other) refuse("ペーンを自分自身と入れ替えることはできません。");
  allowed(layout, "arrange", [id, other]);
  // Each side is its unit: a bound pair changes places as one.
  const a = unitNode(layout.tabs[mustTab(layout, id)]!.root, id)!;
  const b = unitNode(layout.tabs[mustTab(layout, other)]!.root, other)!;
  if (a === b) refuse("結ばれた 2 つのペーンの並びは入れ替えられません。");
  const [idsA, idsB] = [paneIdsOf(a), paneIdsOf(b)];
  const put = (node: LayoutNode): LayoutNode =>
    node === a
      ? b
      : node === b
        ? a
        : node.kind === "pane"
          ? node
          : {
              ...node,
              children: node.children.map((c) => ({ ...c, node: put(c.node) })),
            };
  const swapped = (one: string): string =>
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
    const { zoomed: _zoomed, ...rest } = tab;
    return {
      ...rest,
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
  id: string,
  reverse: boolean,
): WorkspaceLayout {
  const index = mustTab(layout, id);
  allowed(layout, "arrange", [id]);
  const tab = layout.tabs[index]!;
  const parent = parentOf(tab.root, unitNode(tab.root, id)!);
  if (parent === undefined)
    refuse("このペーンはタブに 1 つだけのため、回転できません。");
  const nodes = parent.children.map((c) => c.node);
  const turned = reverse
    ? [...nodes.slice(1), nodes[0]!]
    : [nodes[nodes.length - 1]!, ...nodes.slice(0, -1)];
  const rotated: LayoutNode = {
    ...parent,
    children: parent.children.map((c, i) => ({ ...c, node: turned[i]! })),
  };
  const put = (node: LayoutNode): LayoutNode =>
    node === parent
      ? rotated
      : node.kind === "pane"
        ? node
        : {
            ...node,
            children: node.children.map((c) => ({ ...c, node: put(c.node) })),
          };
  return withTab(layout, index, { ...tab, root: put(tab.root) });
}

/**
 * Size a page, in cells of `area`: its width is set on the nearest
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
    const sized = sizeIn(root, id, axis, cells, total, area);
    if (sized === undefined)
      refuse(
        `このペーンには、${axis === "row" ? "幅" : "高さ"}をやり取りする${axis === "row" ? "左右" : "上下"}の隣のペーンがありません。`,
      );
    root = sized;
  }
  return withTab(layout, index, { ...layout.tabs[index]!, root });
}

/**
 * `node` with `id`'s nearest `axis` split ancestor sized so the child
 * holding `id` is `cells` of the split's `extent`: a child fixed along it
 * (`PaneFixed`) takes that as its size from now on; any other is weighted
 * against the children that are not fixed, which give or take the
 * difference (the fixed ones keep theirs). Undefined: no such split.
 */
function sizeIn(
  node: LayoutNode,
  id: string,
  axis: "row" | "column",
  cells: number,
  extent: number,
  area: LayoutArea,
): LayoutNode | undefined {
  if (node.kind === "pane") return undefined;
  const sizes = splitCells(node, extent, area);
  const at = node.children.findIndex((child) =>
    paneIdsOf(child.node).includes(id),
  );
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
  const target = Math.min(extent - others, Math.max(1, cells));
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
      `このペーンと${axis === "row" ? "幅" : "高さ"}をやり取りする${axis === "row" ? "左右" : "上下"}の隣のペーンは、どれもサイズが固定されています (pane fix)。`,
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
        ? { ...one, weight }
        : free.includes(i)
          ? { ...one, weight: one.weight * scale }
          : one,
    ),
  };
}

/** `node` (a pane) with its fixed size along `axis` set to `pixels`. */
function withFixed(
  node: LayoutNode,
  axis: "row" | "column",
  pixels: number,
): LayoutNode {
  if (node.kind !== "pane") return node;
  return {
    ...node,
    fixed: { ...node.fixed, [axis === "row" ? "width" : "height"]: pixels },
  };
}

/** `pane fix`'s word: fix, free, or the other of what it is. */
export type FixWord = "on" | "off" | "toggle";

/**
 * Fix pane `id`'s size, or free it (`PaneFixed`), and nothing moves:
 * fixed, it keeps its width and height as they are now (`area`'s cells in
 * its cell's pixels); freed, its split's children are weighted by the
 * sizes they have now, so it shares by the size it had.
 */
export function fixSize(
  layout: WorkspaceLayout,
  id: string,
  to: FixWord,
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
    const holds = here.children.some(
      (child) => child.node.kind === "pane" && child.node.id === id,
    );
    return {
      ...here,
      children: here.children.map((child, i) => ({
        node: freed(
          child.node,
          row ? sizes[i]! : width,
          row ? height : sizes[i]!,
        ),
        weight: holds ? sizes[i]! : child.weight,
      })),
    };
  };
  return withTab(layout, index, {
    ...tab,
    root: freed(tab.root, area.cols, area.rows),
  });
}

/** A stored fixed size: its width and height when each is a size; none when neither is. */
function readFixed(value: unknown): PaneFixed | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const size = (one: unknown) =>
    typeof one === "number" && Number.isFinite(one) && one > 0
      ? one
      : undefined;
  const width = size(v["width"]);
  const height = size(v["height"]);
  if (width === undefined && height === undefined) return undefined;
  return {
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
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
    const ids = paneIdsOf(root);
    const focused =
      typeof t["focused"] === "string" && ids.includes(t["focused"])
        ? t["focused"]
        : ids[0]!;
    const zoomed =
      typeof t["zoomed"] === "string" && ids.includes(t["zoomed"])
        ? { zoomed: t["zoomed"] }
        : {};
    const name =
      typeof t["name"] === "string" && t["name"].trim() !== ""
        ? { name: t["name"] }
        : {};
    const previous =
      typeof t["previous"] === "string" &&
      t["previous"] !== focused &&
      ids.includes(t["previous"])
        ? { previous: t["previous"] }
        : {};
    if (t["locked"] !== undefined && t["locked"] !== true) return undefined;
    tabs.push({
      root: normal(root),
      focused,
      ...zoomed,
      ...name,
      ...previous,
      ...(t["locked"] === true ? { locked: true as const } : {}),
    });
  }
  // An owned page shown twice is not a layout.
  const owned = new Set<string>();
  for (const tab of tabs)
    for (const one of leaves({ tabs: [tab], active: 0 }).flatMap(
      (node): readonly PageRef[] => [node, ...(node.under ?? [])],
    )) {
      if (!OWNED[one.of]) continue;
      const key = `${one.of}\u0000${pageOf(one)}`;
      if (owned.has(key)) return undefined;
      owned.add(key);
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
  if (v["kind"] === "pane") {
    if (typeof v["id"] !== "string" || seen.has(v["id"])) return undefined;
    const of = PAGE_KINDS.find((kind) => kind === v["of"]);
    if (of === undefined) return undefined;
    const page = v["page"];
    const given = v["given"];
    if (page !== undefined && typeof page !== "string") return undefined;
    if (
      given !== undefined &&
      (typeof given !== "number" || !Number.isInteger(given) || given < 0)
    )
      return undefined;
    seen.add(v["id"]);
    const under: PageRef[] = [];
    if (v["under"] !== undefined) {
      if (!Array.isArray(v["under"])) return undefined;
      for (const raw of v["under"] as unknown[]) {
        if (typeof raw !== "object" || raw === null) return undefined;
        const u = raw as Record<string, unknown>;
        const kind = PAGE_KINDS.find((one) => one === u["of"]);
        if (typeof u["id"] !== "string" || seen.has(u["id"])) return undefined;
        if (kind === undefined) return undefined;
        if (u["page"] !== undefined && typeof u["page"] !== "string")
          return undefined;
        seen.add(u["id"]);
        under.push({
          id: u["id"],
          of: kind,
          ...(u["page"] === undefined ? {} : { page: u["page"] }),
        });
      }
    }
    return {
      kind: "pane",
      id: v["id"],
      of,
      ...(page === undefined ? {} : { page }),
      ...(given === undefined ? {} : { given }),
      ...(under.length === 0 ? {} : { under }),
      ...(v["side"] === true ? { side: true as const } : {}),
      ...(() => {
        const fixed = readFixed(v["fixed"]);
        return fixed === undefined ? {} : { fixed };
      })(),
    };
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
  if (v["bound"] !== undefined) {
    if (
      v["bound"] !== true ||
      children.length !== 2 ||
      children.some((child) => child.node.kind !== "pane")
    )
      return undefined;
    return { kind: "split", axis: v["axis"], children, bound: true };
  }
  return { kind: "split", axis: v["axis"], children };
}

/**
 * The tab on screen, renamed (`pane tab rename`); an empty name gives it
 * back its focused pane's label.
 */
export function renameTab(
  layout: WorkspaceLayout,
  name: string,
): WorkspaceLayout {
  const tab = layout.tabs[layout.active]!;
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
  to: "on" | "off" | "toggle",
): WorkspaceLayout {
  const tab = layout.tabs[index];
  if (tab === undefined) refuse(`タブ ${String(index + 1)} はありません。`);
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
function terminalsOf(tab: LayoutTab): readonly string[] {
  const out: string[] = [];
  const walk = (node: LayoutNode) => {
    if (node.kind === "split")
      for (const child of node.children) walk(child.node);
    else if (node.of === "terminal") out.push(node.id);
  };
  walk(tab.root);
  return out;
}

/**
 * Each broadcasting tab's receivers: the terminals typing in any one of
 * which is written to them all. A terminal under another page (a stack)
 * and every other kind of page are in none.
 */
export function broadcastReceivers(
  layout: WorkspaceLayout,
): readonly (readonly string[])[] {
  return layout.tabs
    .filter((tab) => tab.broadcast === true)
    .map(terminalsOf)
    .filter((set) => set.length > 0);
}

/** Whether pane `id` receives its tab's broadcast: a terminal on top, in a broadcasting tab. */
export function receivesBroadcast(
  layout: WorkspaceLayout,
  id: string,
): boolean {
  return broadcastReceivers(layout).some((set) => set.includes(id));
}

/** Where a pane's page is rendered: here, or at another pane. */
export type Rendering =
  | { readonly kind: "live" }
  | { readonly kind: "dimmed"; readonly at: string };

/**
 * Every page's rendering. A page has one live rendering, and only
 * the panes on screen compete for it: of the panes showing it in the tab
 * on screen, the one given it last (`given`) is live and the others are
 * placeholders for it, dimmed, saying where it is. A pane in another tab
 * is no placeholder: it is live when its tab comes on screen, by this same
 * rule, and until then names the pane that draws the page now. A
 * page no pane of the tab on screen shows is drawn by the pane given
 * it last, wherever that is. A pane that closes leaves the tree, so the
 * rendering returns to the one given it before; a placeholder taken back
 * (`takeRendering`) is given it last.
 */
export function renderings(
  layout: WorkspaceLayout,
): ReadonlyMap<string, Rendering> {
  const all = leaves(layout);
  const shown = layout.tabs[layout.active];
  const onScreen = new Set(shown === undefined ? [] : paneIdsOf(shown.root));
  const key = (one: PaneNode) => `${one.of}\u0000${pageOf(one)}`;
  const live = new Map<string, PaneNode>();
  for (const one of all) {
    const held = live.get(key(one));
    const better =
      held === undefined ||
      (onScreen.has(one.id) && !onScreen.has(held.id)) ||
      (onScreen.has(one.id) === onScreen.has(held.id) &&
        (one.given ?? 0) > (held.given ?? 0));
    if (better) live.set(key(one), one);
  }
  return new Map(
    all.map((one) => {
      const at = live.get(key(one))!.id;
      return [
        one.id,
        at === one.id
          ? ({ kind: "live" } as const)
          : ({ kind: "dimmed", at } as const),
      ];
    }),
  );
}

/**
 * A view shows another page of its kind (a browser view, another of the
 * Workspace's web tabs), and draws it: it is given it last. Refused for
 * every pane that is not a view (`VIEWS`): its page is never replaced.
 */
export function retarget(
  layout: WorkspaceLayout,
  id: string,
  page: string,
): WorkspaceLayout {
  allowed(layout, "switch", [id]);
  const node = nodeOf(layout, id);
  if (!VIEWS[node.of])
    refuse(
      `${KIND_WORDS[node.of]}のペーンは自分のページだけを表示します。別のものには替えられません。`,
    );
  return replaced(layout, id, {
    ...node,
    page,
    given: highestGiven(layout) + 1,
  });
}

/** A placeholder takes its page's rendering back: it is given it last. */
export function takeRendering(
  layout: WorkspaceLayout,
  id: string,
): WorkspaceLayout {
  const last = highestGiven(layout);
  const given = (node: LayoutNode): LayoutNode =>
    node.kind === "pane"
      ? node.id === id
        ? { ...node, given: last + 1 }
        : node
      : {
          ...node,
          children: node.children.map((child) => ({
            ...child,
            node: given(child.node),
          })),
        };
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({ ...tab, root: given(tab.root) })),
  };
}

/** A rectangle in pixels, as the window lays its regions. */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The seam after child `index` of the split at `path`, in pixels. */
export interface PixelSeam {
  /** The split, by its children's indices from the tab's root. */
  readonly path: readonly number[];
  readonly index: number;
  readonly axis: "row" | "column";
  /** The seam's own line: `seam` pixels across, the split's length long. */
  readonly line: PixelRect;
  /** The split's rectangle: what a drag of the seam shares out. */
  readonly split: PixelRect;
  /** The split's children's shares, summing to 1. */
  readonly shares: readonly number[];
  /** The pixels the shares are of: the split's length less its seams. */
  readonly room: number;
  /** The two panes it lies between are bound: drawn with the link mark. */
  readonly bound?: true;
}

/** A drag's shares for one split of a tab, laid over its weights. */
export interface DividingShares {
  readonly path: string;
  readonly shares: readonly number[];
}

/**
 * Where a tab's panes go in `rect`, in whole pixels, a seam of `seam`
 * pixels between each two: the one placement every page's region and
 * the tree's own chrome are laid by (`model/windowLayout.ts`). A zoomed pane
 * takes the whole rectangle and no seam is drawn.
 */
export function layOutPixels(
  tab: LayoutTab,
  rect: PixelRect,
  seam: number,
  dividing?: DividingShares,
): {
  readonly panes: ReadonlyMap<string, PixelRect>;
  readonly seams: readonly PixelSeam[];
} {
  if (tab.zoomed !== undefined)
    return { panes: new Map([[tab.zoomed, rect]]), seams: [] };
  const panes = new Map<string, PixelRect>();
  const seams: PixelSeam[] = [];
  const walk = (node: LayoutNode, box: PixelRect, path: readonly number[]) => {
    if (node.kind === "pane") {
      panes.set(node.id, box);
      return;
    }
    const row = node.axis === "row";
    const dragged =
      dividing !== undefined &&
      dividing.path === path.join(".") &&
      dividing.shares.length === node.children.length
        ? dividing.shares
        : undefined;
    const length = row ? box.width : box.height;
    const room = Math.max(0, length - seam * (node.children.length - 1));
    const shares =
      dragged ?? splitShares(node, room, 1, row ? PANE_LEAST_WIDTH : 0);
    const sizes = pixelExtents(shares, room);
    let offset = 0;
    node.children.forEach((child, index) => {
      const size = sizes[index]!;
      const inner: PixelRect = row
        ? { x: box.x + offset, y: box.y, width: size, height: box.height }
        : { x: box.x, y: box.y + offset, width: box.width, height: size };
      walk(child.node, inner, [...path, index]);
      offset += size;
      if (index < node.children.length - 1) {
        const line: PixelRect = row
          ? { x: box.x + offset, y: box.y, width: seam, height: box.height }
          : { x: box.x, y: box.y + offset, width: box.width, height: seam };
        seams.push({
          path,
          index,
          axis: node.axis,
          line,
          split: box,
          shares,
          room,
          ...(node.bound === true ? { bound: true as const } : {}),
        });
        offset += seam;
      }
    });
  };
  walk(tab.root, rect, []);
  return { panes, seams };
}

/** Whole-pixel sizes for shares of `total`, tiling it exactly. */
function pixelExtents(shares: readonly number[], total: number): number[] {
  const whole = shares.reduce((a, b) => a + b, 0) || 1;
  const out: number[] = [];
  let used = 0;
  let acc = 0;
  for (const [i, share] of shares.entries()) {
    acc += share;
    const end =
      i === shares.length - 1 ? total : Math.round((acc / whole) * total);
    const size = Math.max(0, end - used);
    out.push(size);
    used += size;
  }
  return out;
}
