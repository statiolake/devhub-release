/**
 * Where everything in the window is, decided in one place
 * (`docs/window-and-pages.md`, "One document, laid out by CSS"). It is pure, so
 * the page that lays the regions out (`shell/window/ShellDocument.tsx`) and
 * main, which reads `keyboardChild` to say where the keys go, have the same
 * answer.
 *
 * A number named after a token here is the counterpart of the one in
 * `tokens.css` that the stylesheets draw inside the regions by; a test holds
 * the two equal. The window's own are told the pages (`chromeVariables`).
 */

import type { SidebarSnapshot } from "./appModel.js";
import { clamp } from "./clamp.js";
import { byCodeUnit } from "./nameOrder.js";
import type { PageId, PaneId, WorkspaceId } from "./ids.js";
import {
  type LayoutRect,
  type Size,
  within,
  type Point,
  wholeOf,
} from "./geometry.js";
import type { TitleBarMode } from "./configTables/appearance.js";
import {
  type PaneNode,
  type WorkspaceLayout,
  panesOfTab,
  focusedPane,
  tabOnScreen,
} from "./layoutShape.js";
import { layOutPixels, type DividedSplit } from "./layoutPlaces.js";
import { drawnElsewhere } from "./layoutRenderings.js";
import { isPageOf, type Page, PAGE_KIND, type PageKind } from "./page.js";
import { pageOf, type WorkspacePages } from "./workspacePages.js";

/**
 * `--titlebar-height`: the band the traffic lights sit in, either chrome: a
 * plain titled macOS window's own, as measured (`docs/window-and-pages.md`,
 * "The title bar is one number, and it is main's").
 */
const TITLE_BAR_HEIGHT = 32;
/** One traffic light's frame, square, measured with the bar. */
const TRAFFIC_LIGHT_SIZE = 14;
/** `--traffic-light-span`: how far the lights reach from the leading edge. */
const TRAFFIC_LIGHT_SPAN = 76;
/**
 * `--space-3`: the margin the rail leaves each side of its glyph column. The
 * page's `--sidebar-rail-collapsed-width` is written in it too: in any other,
 * the marks sit off the middle of their own column.
 */
export const SIDEBAR_RAIL_MARGIN = 12;
/** `--icon-size`: the rail's one column, a row's glyph. */
export const ICON_SIZE = 16;
/**
 * How far a divider's hit area reaches past its line on either side: a click on
 * either neighbour is taken from it no further than this from its edge.
 */
export const SEAM_REACH = 3;
/**
 * `--sidebar-overlay-shadow`: the room past the floating Sidebar's trailing
 * edge that its shadow (`--elevation-float`) is drawn in.
 */
const SIDEBAR_OVERLAY_SHADOW = 24;
/** Between a tooltip and the row it is about. */
const TOOLTIP_GAP = 6;
/** How close a tooltip may come to the window's own edges. */
const TOOLTIP_MARGIN = 4;

/**
 * What the content area holds, as main reads it off the model: `agent` and
 * `none` both have no editor on screen, and are different states of the page.
 */
export type SurfaceArrangement =
  | {
      readonly kind: "editor";
      readonly editorKey: string;
    }
  /**
   * The Orchestrator's row before a Workspace is open at its folder: its board
   * and Start.
   */
  | { readonly kind: "agent" }
  /** Nothing to show — starting, or a folder that is gone. */
  | { readonly kind: "none" };

/**
 * Which half the model gives the keyboard to; `keyboardChild` says where it
 * goes.
 */
export type KeyboardHalf = "editor" | "agents" | "sidebar";

export interface LayoutState {
  readonly titleBar: TitleBarMode;
  readonly sidebar: SidebarSnapshot & {
    /**
     * The page floats the expanded Sidebar over the content, or it is landing
     * (`useSidebarOverlay.ts`).
     */
    readonly overlay?: boolean;
  };
  readonly surface: SurfaceArrangement;
  readonly keyboard: KeyboardHalf;
}

export interface LaidWindow {
  readonly windowSize: Size;
  readonly state: LayoutState;
}

export interface LayoutInput extends LaidWindow {
  /** Whether a question is standing: it covers the window. */
  readonly picker: boolean;
  /** Every one that is mounted. */
  readonly trees?: readonly WorkspaceTree[];
  /** A seam of a tree being dragged: its shares, until main has them. */
  readonly dividing?: TreeDividing;
  /** Every Workspace whose Editor page is mounted. */
  readonly editors?: readonly WorkspaceId[];
}

/**
 * The row a tooltip is about, in the window's coordinates, and how big the box
 * came out, which only a laid-out box knows.
 */
export interface TooltipPlacement {
  readonly anchor: LayoutRect;
  readonly size: Size;
}

export type ChildIdentity =
  | { readonly kind: "shell" }
  | { readonly kind: "sidebar" }
  | { readonly kind: "agents" }
  /**
   * A Workspace's layout tree's own UI (`docs/panes.md`): its tab
   * strip, the seams between its panes, the placeholders of pages drawn
   * elsewhere.
   */
  | { readonly kind: "tree"; readonly editorKey: string }
  /** One page's renderer, at the pane that holds its live rendering (`pane`). */
  | {
      readonly kind: "page";
      readonly workspaceId: WorkspaceId;
      readonly paneId: PaneId;
      readonly page: Page;
    }
  /**
   * What a Workspace's Editor page draws over its windows (its floats, its
   * pickers), laid over its tree's rectangle; the windows are pages.
   */
  | { readonly kind: "editor"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "picker" };

/** Its layout absent: `WorkspaceSnapshot.layoutEnded` says why. */
export interface WorkspaceTree extends WorkspacePages {
  readonly editorKey: string;
  readonly workspaceId: WorkspaceId;
  /**
   * The Workspace was not shown recently (`main/shell/livePages.ts`), so its
   * pages are not in the window but for `DISCARD_KEEPS`.
   */
  readonly discarded?: true;
}

/**
 * The kinds of page laid though the tree's pages are discarded: an extension's,
 * whose frames' state the extension API has no way to save and restore.
 */
export const DISCARD_KEEPS: ReadonlySet<PageKind> = new Set(["extension"]);

export interface TreeDividing extends DividedSplit {
  readonly workspaceId: WorkspaceId;
}

/**
 * `--inset`: the gap of chrome around every pane's card
 * (`docs/design-language.md`, "Panes, the gap, focus, the handle").
 */
export const PANE_INSET = 8;

/** `--statusline-height`: the window's one status bar. */
export const STATUS_BAR_HEIGHT = 24;

/** `--strip-height`: the tab strip with the panes' top gap (`tabStrip.css`). */
export const TAB_STRIP_HEIGHT = 36;

export const PANE_SEAM = PANE_INSET;

export interface PlacedChild {
  readonly identity: ChildIdentity;
  readonly rect: LayoutRect;
  readonly visible: boolean;
}

/**
 * Electron centres the lights in a band of their own height plus twice `y`, so
 * `y` is what puts their middle on the bar's middle line.
 */
export function trafficLightPosition(): Point {
  const inset = (TITLE_BAR_HEIGHT - TRAFFIC_LIGHT_SIZE) / 2;
  return { x: inset, y: inset };
}

/**
 * The window's chrome geometry as the custom properties `tokens.css` reads and
 * does not declare: every page is served with them in its `<head>`
 * (`shellPageProtocol.ts`).
 */
export function chromeVariables(): ReadonlyArray<readonly [string, string]> {
  return [
    ["--titlebar-height", `${TITLE_BAR_HEIGHT}px`],
    ["--traffic-light-span", `${TRAFFIC_LIGHT_SPAN}px`],
    ["--sidebar-overlay-shadow", `${SIDEBAR_OVERLAY_SHADOW}px`],
    ["--seam-reach", `${SEAM_REACH}px`],
  ];
}

/**
 * How wide the Sidebar's column is. With no title bar of DevHub's own the rail
 * carries the traffic lights, and one narrower than their span would put the
 * close button on an editor.
 */
export function sidebarColumnWidth(state: LayoutState): number {
  if (!state.sidebar.collapsed) return Math.round(state.sidebar.width);
  return state.titleBar === "hidden"
    ? TRAFFIC_LIGHT_SPAN
    : ICON_SIZE + 2 * SIDEBAR_RAIL_MARGIN;
}

/** The content area. */
export function surfaceRect({ windowSize, state }: LaidWindow): LayoutRect {
  const bar = state.titleBar === "shown" ? TITLE_BAR_HEIGHT : 0;
  const x = sidebarColumnWidth(state);
  return {
    x,
    y: bar,
    width: Math.max(0, windowSize.width - x),
    height: Math.max(0, windowSize.height - bar - STATUS_BAR_HEIGHT),
  };
}

/**
 * The window's one status bar (`docs/design-language.md`, "Status bar"), as far
 * from the lowest cards as from the window's edge. Always there, so nothing
 * above it changes size with what has the keys.
 */
export function statusBarRect(window: LaidWindow): LayoutRect {
  const above = surfaceRect(window);
  return {
    x: above.x,
    y: above.y + above.height - PANE_INSET / 2,
    width: above.width,
    height: Math.min(STATUS_BAR_HEIGHT, window.windowSize.height),
  };
}

/**
 * Whose items the status bar shows, by the key the page registers them under
 * (`shell/statusBar/registry.ts`): the page of the pane that has the keys, or
 * gets them back when the Sidebar, a picker or a dialog gives them up.
 */
export function statusPage(input: LayoutInput): string | undefined {
  const surface = input.state.surface;
  if (surface.kind === "agent") return "agents";
  const treeKey = onScreenTree(input);
  if (treeKey === undefined) return undefined;
  const tree = mountedTree(input, treeKey);
  const pane = focusedPane(tree?.layout);
  if (tree === undefined || pane === undefined) return undefined;
  return regionKey(pageRegion(tree, pane));
}

/**
 * The Sidebar's own rectangle: the leading column, under the band the window is
 * dragged by in either chrome. The band is never part of it: a scrollbar inside
 * a drag rectangle moves the window.
 *
 * While the Sidebar floats, this is the card and the room its shadow takes, and
 * nothing else moves: the content area stays laid out from
 * `sidebarColumnWidth`.
 */
export function sidebarRect({ windowSize, state }: LaidWindow): LayoutRect {
  const band = TITLE_BAR_HEIGHT;
  const column = sidebarColumnWidth(state);
  const width =
    state.sidebar.overlay === true
      ? Math.max(
          column,
          Math.min(
            windowSize.width,
            Math.round(state.sidebar.width) + SIDEBAR_OVERLAY_SHADOW,
          ),
        )
      : column;
  return {
    x: 0,
    y: band,
    width,
    height: Math.max(0, windowSize.height - band),
  };
}

/**
 * Where the Sidebar's visible trailing edge is. The floating card's is its full
 * width even while it grows out of the rail, so a tooltip placed against it is
 * outside the card in every frame of the growth rather than overtaken by it.
 */
export function sidebarTrailingEdge({ windowSize, state }: LaidWindow): number {
  const column = sidebarColumnWidth(state);
  if (state.sidebar.overlay !== true) return column;
  return Math.max(
    column,
    Math.min(windowSize.width, Math.round(state.sidebar.width)),
  );
}

/**
 * Whether a pointer at `point` (window coordinates) is still the floating
 * Sidebar's: on the card, or on the tooltip one of its rows raised, beside it.
 * The room the shadow is drawn in is not the card.
 */
export function sidebarOverlayHolds(
  point: Point,
  window: LaidWindow,
  tooltip: TooltipPlacement | undefined,
): boolean {
  const view = sidebarRect(window);
  const card: LayoutRect = {
    ...view,
    width: Math.min(view.width, sidebarTrailingEdge(window)),
  };
  if (within(point, card)) return true;
  return (
    tooltip !== undefined &&
    within(
      point,
      tooltipRect(window.windowSize, tooltip, sidebarTrailingEdge(window)),
    )
  );
}

export function mountedTree(input: LayoutInput, editorKey: string) {
  return input.trees?.find((one) => one.editorKey === editorKey);
}

function hasTree(input: LayoutInput, editorKey: string): boolean {
  return mountedTree(input, editorKey) !== undefined;
}

/**
 * Where the keys go in a Workspace's tree: the page of the pane with the keys,
 * while that pane draws it; else the tree's own UI.
 */
function treeChild(input: LayoutInput, editorKey: string): ChildIdentity {
  const own = { kind: "tree", editorKey } as const;
  const tree = mountedTree(input, editorKey);
  const layout = tree?.layout;
  const pane = focusedPane(layout);
  if (
    tree === undefined ||
    layout === undefined ||
    pane === undefined ||
    drawnElsewhere(layout).has(pane.id)
  )
    return own;
  return pageRegion(tree, pane);
}

/**
 * The most room a tooltip may take. The box is given it as its `max-width` and
 * `max-height`, so one that would not fit wraps as it is laid out rather than
 * being clamped after it was measured.
 */
export function tooltipRoom(windowSize: Size): Size {
  return {
    width: Math.max(0, windowSize.width - 2 * TOOLTIP_MARGIN),
    height: Math.max(0, windowSize.height - 2 * TOOLTIP_MARGIN),
  };
}

/**
 * Where a tooltip goes: beside the row it is about, level with its top, past
 * the Sidebar's visible trailing edge (`column`), so that it covers neither its
 * row nor the next, which the pointer is moving towards. Only the window's edge
 * brings it back: up at the foot, and a box too wide against the trailing edge.
 */
export function tooltipRect(
  windowSize: Size,
  { anchor, size }: TooltipPlacement,
  column: number,
): LayoutRect {
  // A rectangle bigger than the window has no position inside it.
  const width = Math.min(Math.round(size.width), windowSize.width);
  const height = Math.min(Math.round(size.height), windowSize.height);
  const lastX = Math.max(0, windowSize.width - width - TOOLTIP_MARGIN);
  const lastY = Math.max(0, windowSize.height - height - TOOLTIP_MARGIN);
  return {
    x: clamp(
      Math.max(anchor.x + anchor.width, column) + TOOLTIP_GAP,
      TOOLTIP_MARGIN,
      lastX,
    ),
    y: clamp(anchor.y, TOOLTIP_MARGIN, lastY),
    width,
    height,
  };
}

/** The editor key of the Workspace whose layout tree is on screen. */
export function onScreenTree(input: LayoutInput): string | undefined {
  const surface = input.state.surface;
  if (surface.kind !== "editor") return undefined;
  return hasTree(input, surface.editorKey) ? surface.editorKey : undefined;
}

function editorChild(input: LayoutInput): ChildIdentity | undefined {
  const treeKey = onScreenTree(input);
  return treeKey === undefined ? undefined : treeChild(input, treeKey);
}

/**
 * Which region the keys go to. A standing question owns them for as long as it
 * stands: taking focus out of it would leave a dialog on screen that no key
 * reaches.
 */
export function keyboardChild(input: LayoutInput): ChildIdentity {
  if (input.picker) return { kind: "picker" };
  if (input.state.keyboard === "sidebar") return { kind: "sidebar" };
  if (input.state.keyboard === "agents") {
    // Handing the keys to a region that is not on screen is the invisible
    // focus, so anything else falls to the window's own ground, which is always
    // there.
    return agentsVisible(input.state) ? { kind: "agents" } : { kind: "shell" };
  }
  return editorChild(input) ?? { kind: "shell" };
}

function agentsVisible(state: LayoutState): boolean {
  return state.surface.kind === "agent";
}

/**
 * The window's regions, in the order the document draws them, lowest first: by
 * kind, the same whatever is on screen, since moving a region's element would
 * reset what it holds and reload a frame in it. What floats over the content
 * (the Sidebar, a popover, a sheet) is lifted by its tier (`--z-*`,
 * `tokens.css`), not by this list.
 *
 * A region that is not on screen is still laid out, hidden, so coming back to
 * it is a move rather than a reflow.
 */
export function windowRegions(input: LayoutInput): readonly PlacedChild[] {
  const { windowSize, state } = input;
  const editorRect = surfaceRect(input);
  const children: PlacedChild[] = [
    {
      identity: { kind: "shell" },
      rect: wholeOf(windowSize),
      visible: true,
    },
    {
      identity: { kind: "sidebar" },
      rect: sidebarRect(input),
      visible: true,
    },
    // Every Agent is at its pane, a page of a tree.
    {
      identity: { kind: "agents" },
      rect: surfaceRect(input),
      visible: agentsVisible(state),
    },
  ];
  // Its own UI first, then each page's renderer over it.
  const onScreen = onScreenTree(input);
  const pageChildren: PlacedChild[] = [];
  const treeRegions = new Map<WorkspaceId, PlacedChild>();
  for (const tree of input.trees ?? []) {
    const { editorKey } = tree;
    const rect = editorRect;
    const visible = editorKey === onScreen;
    // Laid again as soon as it is on screen, before main has said it lives (a
    // move the document foresaw).
    if (tree.discarded === true && !visible) {
      pageChildren.push(
        ...pageRegions(tree, rect, false, input).filter(
          (child) =>
            child.identity.kind === "page" &&
            DISCARD_KEEPS.has(child.identity.page.content.kind),
        ),
      );
      continue;
    }
    const own: PlacedChild = {
      identity: { kind: "tree", editorKey },
      rect,
      visible,
    };
    children.push(own);
    treeRegions.set(tree.workspaceId, own);
    pageChildren.push(...pageRegions(tree, rect, visible, input));
  }
  // By identity, over every tree at once, so a page whose pane or Workspace
  // moves is the same element in the same place.
  children.push(
    ...pageChildren.sort((a, b) =>
      byCodeUnit(regionKey(a.identity), regionKey(b.identity)),
    ),
  );
  // After every page, so what an Editor page draws is over its windows.
  for (const workspaceId of input.editors ?? []) {
    const tree = treeRegions.get(workspaceId);
    children.push({
      identity: { kind: "editor", workspaceId },
      rect: tree?.rect ?? surfaceRect(input),
      visible: tree?.visible === true,
    });
  }
  return children;
}

/**
 * Where each tab's panes go in the tree's rectangle: under the tab strip (drawn
 * with one tab too, so a second tab moves no pane) and inside the gap.
 */
export function treePanes(
  layout: WorkspaceLayout,
  rect: LayoutRect,
  dividing?: TreeDividing,
): ReturnType<typeof layOutPixels>[] {
  const under = belowChrome(rect, TAB_STRIP_HEIGHT);
  const body = {
    x: under.x + PANE_INSET,
    y: under.y,
    width: Math.max(0, under.width - 2 * PANE_INSET),
    height: Math.max(0, under.height - PANE_INSET),
  };
  return layout.tabs.map((tab) => layOutPixels(tab, body, PANE_SEAM, dividing));
}

/**
 * The sizes a dragged split is drawn with, which are the ones main is told when
 * it is let go: the tree may give less than the pointer asks for
 * (`splitShares`). A split not on screen any more is told as it was asked for:
 * main refuses it, with the reason (`divide`).
 */
export function dividedSizes(
  layout: WorkspaceLayout,
  rect: LayoutRect,
  dividing: TreeDividing,
): readonly number[] {
  const drawn = treePanes(layout, rect, dividing)
    .flatMap(({ seams }) => seams)
    .find(({ splitId }) => splitId === dividing.splitId);
  return drawn?.sizes ?? dividing.sizes;
}

export function dividingIn(
  { dividing }: Pick<LayoutInput, "dividing">,
  workspaceId: WorkspaceId,
): LayoutInput["dividing"] {
  return dividing?.workspaceId === workspaceId ? dividing : undefined;
}

/**
 * Each page's renderer in a tree, at the pane that draws it; one not shown is
 * kept, hidden, at that pane's rectangle in its own tab.
 */
function pageRegions(
  tree: WorkspaceTree,
  rect: LayoutRect,
  treeVisible: boolean,
  input: LayoutInput,
): PlacedChild[] {
  const layout = tree.layout;
  if (layout === undefined) return [];
  const dividing = dividingIn(input, tree.workspaceId);
  const panes = treePanes(layout, rect, dividing);
  const elsewhere = drawnElsewhere(layout);
  const onScreen = tabOnScreen(layout);
  const out: PlacedChild[] = [];
  layout.tabs.forEach((tab, index) => {
    for (const pane of panesOfTab(tab)) {
      if (elsewhere.has(pane.id)) continue;
      const at = panes[index]!.panes.get(pane.id);
      out.push({
        identity: pageRegion(tree, pane),
        rect:
          at ?? (tab.zoomedId && panes[index]!.panes.get(tab.zoomedId)) ?? rect,
        visible:
          treeVisible &&
          tab === onScreen &&
          // A pane a zoom hides has no place.
          at !== undefined,
      });
    }
  });
  return out;
}

export function pageRegion(
  tree: WorkspaceTree,
  pane: PaneNode,
): Extract<ChildIdentity, { readonly kind: "page" }> {
  return {
    kind: "page",
    workspaceId: tree.workspaceId,
    paneId: pane.id,
    page: pageOf(tree, pane.pageId),
  };
}

/** The browser page a region is of; undefined: it is of none. */
export function browserPageIn(identity: ChildIdentity): PageId | undefined {
  return identity.kind === "page" && isPageOf(identity.page, "browser")
    ? identity.page.id
    : undefined;
}

/** The key of a page whose region is its own (`regionKey`). */
export const ownPageKey = (id: PageId): string => `page:${id}`;

/**
 * The key a region is mounted, registered and marked by
 * (`data-region-key`), and its status items are kept by (`statusPage`).
 */
export function regionKey(identity: ChildIdentity): string {
  switch (identity.kind) {
    case "tree":
      return `tree:${identity.editorKey}`;
    case "page":
      // It stays mounted while this stays. A page's region is the page's,
      // whatever pane draws it, except of a strip: such a page is a view of
      // main's, laid to the slot (`browserPlaces.ts`), and the region draws its
      // pane's chrome round whichever page the pane shows, so it is the pane's.
      return PAGE_KIND[identity.page.content.kind].inStrip
        ? `pane:${identity.paneId}`
        : ownPageKey(identity.page.id);
    case "editor":
      return `${identity.kind}:${identity.workspaceId}`;
    default:
      return identity.kind;
  }
}

export function belowChrome(
  slot: LayoutRect,
  chromeHeight: number,
): LayoutRect {
  const top = clamp(chromeHeight, 0, slot.height);
  return {
    x: slot.x,
    y: slot.y + top,
    width: slot.width,
    height: Math.max(0, slot.height - top),
  };
}
