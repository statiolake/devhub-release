/**
 * Where everything in the window is, decided in one place.
 *
 * The window is one document (`docs/window-and-pages.md`): the Sidebar, the
 * title bar, the Agents, the conversations, every Workspace's terminal, its
 * page host and its Editor are regions of the shell page, each laid at a
 * rectangle this module computes from the arrangement main publishes
 * (`LayoutState`) and the window's size. The page lays them out
 * (`shell/window/Regions.tsx`); main reads `keyboardChild` to say where the
 * keys go. It is pure, so both read the same answer.
 *
 * # The numbers
 *
 * They are the counterparts of the tokens in `shell/styles/tokens.css`, and
 * they are named after them. Both spellings exist because the regions are
 * placed from them and the stylesheets draw inside the regions; what stops
 * them drifting is that every region is laid at the width *this* module
 * computed, so a disagreement about the sidebar is a disagreement about a
 * number neither side is free to invent.
 *
 * The window's own two — the title bar's height and the lights' span — are
 * facts about the native window rather than about the page, so they are said
 * here once and the page is *told* them: `chromeVariables` is written into
 * its `<head>` as it is served (`shellPageProtocol.ts`), and the stylesheets
 * only read them.
 */

import type { TitleBarMode } from "./config.js";
import {
  leaves,
  layOutPixels,
  renderings,
  pageOf,
  PAGE_KINDS,
  type DividingShares,
  type PageKind,
  type WorkspaceLayout,
} from "./layoutTree.js";

/**
 * `--titlebar-height`: the band the traffic lights sit in, either chrome.
 *
 * A plain titled macOS window's own bar, measured rather than remembered: on
 * macOS 26 an `NSWindow` with `.titled` has a 32pt title bar with 14pt lights
 * whose frames start 9pt from the top and 9pt from the leading edge. (It was
 * 28pt before Tahoe; the number is the system's, not a taste.) DevHub's bar is
 * that bar, and the lights are placed from it — see `trafficLightPosition`.
 */
const TITLE_BAR_HEIGHT = 32;
/**
 * One traffic light's frame, square. Measured with the bar above: it is what
 * the lights' centre is worked out from, so it is the only other number the
 * placement is allowed to have.
 */
const TRAFFIC_LIGHT_SIZE = 14;
/** `--traffic-light-span`: how far the lights reach from the leading edge. */
const TRAFFIC_LIGHT_SPAN = 76;
/**
 * `--space-3`: the margin the rail leaves each side of its glyph column.
 *
 * It said `--sidebar-rail-width` and it was 14, which was a token that sized a
 * leading gutter rather than this margin, and 14 was not that token's value
 * either. So the layout gave the collapsed column 44px while the page drew a
 * 40px column inside it, and the rail's marks sat two pixels off the middle
 * of their own column — the one place in the Sidebar where being on the column is
 * the whole design. The page's number is `--sidebar-rail-collapsed-width`, and
 * this is the term it is written in.
 */
const SIDEBAR_RAIL_MARGIN = 12;
/** `--sidebar-glyph-width`, per density. */
const SIDEBAR_GLYPH_WIDTH = { compact: 16, comfortable: 18 } as const;
/**
 * A seam's width in the layout: its line, and nothing else.
 *
 * Every divider between two areas — panes of a tree, the content and its
 * page host, the Orchestrator's board and its conversation —
 * takes exactly the one pixel it paints, so the line is flush against both
 * neighbours whatever they draw (project-items#190): a five-pixel strip of
 * ground beside the line read as a gap next to a white web page.
 *
 * The hand still finds more than a pixel: the divider's element reaches
 * `SEAM_REACH` past its line on either side, over its neighbours, in the same
 * document (`--seam-reach`, `chromeVariables`). It takes no room in the
 * layout, and a drag keeps the pointer with `setPointerCapture` wherever it
 * goes, over a web page included.
 */
export const SEAM_LINE = 1;
/**
 * How far a divider's hit area reaches past its line on either side: the
 * width of the old strip, split evenly over the two neighbours, so the
 * divider is as easy to take as it was and a click on either neighbour is
 * taken from it no more than three pixels from its edge.
 */
export const SEAM_REACH = 3;
/**
 * `--sidebar-overlay-shadow`: the room past the floating Sidebar's trailing
 * edge that its shadow is drawn in.
 *
 * Compact mode's overlay is the rail growing to the right, the way a
 * browser's vertical tab bar floats its full width over the page while the
 * pointer is on the strip: the same left edge and the same top as the rail,
 * so nothing in it moves but its trailing edge. The region is the card and
 * the room its shadow takes (the float's elevation, `--elevation-float`,
 * is held to it by a test); a press in that room closes the
 * overlay at once (`useSidebarOverlay.ts`).
 */
const SIDEBAR_OVERLAY_SHADOW = 24;
/** Between a tooltip and the row it is about. */
const TOOLTIP_GAP = 6;
/** How close a tooltip may come to the window's own edges. */
const TOOLTIP_MARGIN = 4;

export type SidebarDensity = keyof typeof SIDEBAR_GLYPH_WIDTH;

export interface LayoutSize {
  readonly width: number;
  readonly height: number;
}

export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * What the content area holds, as main reads it off the model.
 *
 * Deliberately not "is an editor visible": `agent` and `none` are both "no
 * editor on screen" and they are different states of the page. The page used to
 * answer this with one word over IPC (`ContentSurfaceWire`); it is the same
 * question, asked of the model where the answer already lives.
 *
 * The editor area is the Workspace's terminal page (`docs/terminal-mode.md`).
 */
export type SurfaceArrangement =
  /** One Workspace's editor area, the whole content area. */
  | {
      readonly kind: "editor";
      readonly editorKey: string;
    }
  /**
   * The Orchestrator row: its board and its agent over the whole area
   * (the Agents region); the editor areas stay built, none shown.
   */
  | { readonly kind: "agent" }
  /** Nothing to show — starting, or a folder that is gone. */
  | { readonly kind: "none" };

/**
 * Which child the keyboard belongs to.
 *
 * The other half of the question the page's one word used to answer, and the
 * reason it had to be two: in a split both panes are drawn, and the one the
 * person selected is the Agent — a split is only ever entered by asking for an
 * Agent beside its editor. Reading visibility gave the keys to the editor
 * every time.
 *
 * It used to be two words, `editor` and `page`, and `page` named the Sidebar
 * and the Agent's pane at once, left for the page to sort out. Each is a
 * region of the window's document, so the answer names one of them.
 */
export type KeyboardHalf = "editor" | "agents" | "sidebar";

/** Everything about the arrangement that is not the window's own size. */
export interface LayoutState {
  readonly titleBar: TitleBarMode;
  readonly density: SidebarDensity;
  readonly sidebar: {
    readonly width: number;
    readonly collapsed: boolean;
    /**
     * The page is floating the expanded Sidebar over the content: compact
     * mode under the pointer, or the moment it lands as compact mode is
     * turned off (`useSidebarOverlay.ts`). Only the Sidebar's own region
     * moves for it — see `sidebarRect` — and absent is no overlay.
     */
    readonly overlay?: boolean;
  };
  readonly surface: SurfaceArrangement;
  readonly keyboard: KeyboardHalf;
}

export interface LayoutInput {
  readonly windowSize: LayoutSize;
  readonly state: LayoutState;
  /** Whether a question is standing: it covers the window. */
  readonly picker: boolean;
  /**
   * Every Workspace's layout tree that is mounted (`model/layoutTree.ts`),
   * by its Workspace's editor key, drawn in the editor's rectangle — the
   * whole content area, or a split's left half (`docs/terminal-mode.md`).
   * Absent is none.
   */
  readonly trees?: readonly TreeEntry[];
  /** A seam of a tree being dragged: its shares, until main has them. */
  readonly dividing?: TreeDividing;
  /**
   * Every Workspace whose Editor page is mounted (`docs/editor.md`), by
   * Workspace id: its windows are pages of its tree, and what the page
   * draws over them (its floats, its pickers) is laid over the tree's
   * rectangle. Absent is none.
   */
  readonly editors?: readonly string[];
}

/**
 * Everything needed to place a tooltip: the row it is about, in the window's
 * coordinates, and how big the box came out — how a sentence wraps is the
 * one thing here only a laid-out box knows.
 */
export interface TooltipPlacement {
  readonly anchor: LayoutRect;
  readonly size: LayoutSize;
}

export type ChildIdentity =
  | { readonly kind: "shell" }
  | { readonly kind: "sidebar" }
  | { readonly kind: "agents" }
  /** The GUI Agents' conversations, laid where the Agents region is. */
  | { readonly kind: "conversations" }
  /**
   * A Workspace's layout tree's own UI (`docs/decisions/layout.md`): its
   * tab strip, the seams between its panes, the placeholders of pages
   * rendered elsewhere, what it says when it has nothing laid out.
   */
  | { readonly kind: "tree"; readonly editorKey: string }
  /**
   * One page's renderer — a terminal, an Agent, … — laid at the
   * rectangle of the pane holding its live rendering (`pane`). What keeps
   * it mounted is `regionPage`.
   */
  | {
      readonly kind: "page";
      readonly workspaceId: string;
      readonly of: PageKind;
      readonly page: string;
      readonly pane: string;
    }
  /**
   * A Workspace's Editor page: what it draws over its windows (its floats,
   * its pickers, its file tree's questions), laid over its tree's
   * rectangle and letting the pointer through where it draws nothing. Its
   * windows are pages (`of: "editor"`) like every other page.
   */
  | { readonly kind: "editor"; readonly workspaceId: string }
  /** A standing question, over everything. */
  | { readonly kind: "picker" };

/** A Workspace's layout tree in the window. */
export interface TreeEntry {
  readonly editorKey: string;
  readonly workspaceId: string;
  /** Absent while nothing is laid out (`terminalEnded` says why). */
  readonly layout?: WorkspaceLayout;
  /**
   * Its pages are not in the window: the Workspace was not shown recently
   * (`main/shell/livePages.ts`). Its tree's own UI and its pages are not
   * laid, but an extension's page, whose frames hold what only the
   * extension knows (`DISCARD_KEEPS`); shown again, it is all laid again.
   */
  readonly discarded?: true;
}

/**
 * The kinds of page laid for a tree whose pages are discarded
 * (`TreeEntry.discarded`): an extension's page, whose frames' state the
 * extension API has no way to save and restore.
 */
export const DISCARD_KEEPS: ReadonlySet<PageKind> = new Set(["page"]);

/** A tree's seam being dragged: the split's shares while it moves. */
export interface TreeDividing extends DividingShares {
  readonly workspaceId: string;
  readonly tab: number;
}

/**
 * `--inset`: the gap of chrome around every pane's card — between two
 * panes, and between the panes and the body's left, right and bottom edges
 * (`docs/design-language.md`, "Panes, the gap, focus, the handle").
 */
export const PANE_INSET = 8;

/** `--statusline-height`: the window's one status bar. */
export const STATUS_BAR_HEIGHT = 24;

/**
 * `--strip-height`: the tab strip (`TabStrip.tsx`), a tab and the gap
 * under it, which is the panes' top gap.
 */
export const TAB_STRIP_HEIGHT = 36;

/** The seam between two panes of a tree, in pixels: the gap. */
export const PANE_SEAM = PANE_INSET;

export interface LayoutChild {
  readonly identity: ChildIdentity;
  readonly rect: LayoutRect;
  readonly visible: boolean;
}

/**
 * Where the window's traffic lights go: centred in the title bar, and as far
 * from the leading edge as from the top.
 *
 * Derived, never tuned. Electron centres the lights in a band of their own
 * height plus twice `y`, so `y` is what puts their middle on the bar's middle
 * line — the bar's height changes and they follow. `x` is the same inset,
 * which is where a plain titled window keeps them (9pt each way on a 32pt
 * bar). Left to `hiddenInset` alone they sat at Electron's fixed (12, 11),
 * which centred them in a 36pt band under a 38pt bar: a pixel high, and a
 * second number nobody here owned.
 */
export function trafficLightPosition(): { x: number; y: number } {
  const inset = (TITLE_BAR_HEIGHT - TRAFFIC_LIGHT_SIZE) / 2;
  return { x: inset, y: inset };
}

/**
 * The window's chrome geometry as the custom properties the pages read.
 *
 * Every page is served with these in its `<head>` (`shellPageProtocol.ts`),
 * which is how a page knows how tall the bar is without keeping a copy of the
 * number: `tokens.css` reads `--titlebar-height`, `--traffic-light-span` and
 * `--seam-reach` and declares none of them.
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
 * How wide the Sidebar's column is, hairline included.
 *
 * Collapsed it is a rail, and how wide a rail may be is a fact about the
 * *window*: with no title bar of DevHub's own the Sidebar carries the traffic
 * lights, and a rail narrower than their span would put the close button on a
 * editor. With a bar above it the lights are up there and the rail is only
 * its glyph column with the leading inset on each side.
 */
export function sidebarColumnWidth(state: LayoutState): number {
  if (!state.sidebar.collapsed) return Math.round(state.sidebar.width);
  return state.titleBar === "hidden"
    ? TRAFFIC_LIGHT_SPAN
    : SIDEBAR_GLYPH_WIDTH[state.density] + 2 * SIDEBAR_RAIL_MARGIN;
}

/**
 * The content area: everything that is not the Sidebar and not the title bar.
 *
 * The bar exists in exactly one of the two chromes. With it the area starts
 * below it and carries the hairline that continues the Sidebar's trailing
 * edge; without it the Sidebar keeps that band clear at its own top instead
 * and the area is the whole window's height.
 */
export function surfaceRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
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
 * The window's one status bar (`docs/design-language.md`, "Status bar"):
 * across the content area, centred in the band of chrome between the
 * lowest card's bottom edge and the window's (the gap under the cards and
 * the room the layout keeps for the bar), so it stands as far from the
 * cards as from the window's edge. Always there, so nothing above it
 * changes size with what has the keys.
 */
export function statusBarRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const above = surfaceRect(windowSize, state);
  return {
    x: above.x,
    y: above.y + above.height - PANE_INSET / 2,
    width: above.width,
    height: Math.min(STATUS_BAR_HEIGHT, windowSize.height),
  };
}

/**
 * Whose items the status bar shows, as the key the page registers them
 * under (`shell/statusBar/registry.ts`): the top page of the pane that has
 * the keys in the tree on screen, or gets them back when the Sidebar, a
 * picker or a dialog gives them up; the Orchestrator row's own page; none
 * with no pane.
 */
export function statusPage(input: LayoutInput): string | undefined {
  const surface = input.state.surface;
  if (surface.kind === "agent") return "agents";
  const treeKey = onScreenTree(input);
  if (treeKey === undefined) return undefined;
  const tree = (input.trees ?? []).find((one) => one.editorKey === treeKey);
  const layout = tree?.layout;
  const tab = layout?.tabs[layout.active];
  if (tree === undefined || layout === undefined || tab === undefined)
    return undefined;
  const pane = leaves(layout).find((one) => one.id === tab.focused);
  if (pane === undefined) return undefined;
  return regionKey({
    kind: "page",
    workspaceId: tree.workspaceId,
    of: pane.of,
    page: pageOf(pane),
    pane: pane.id,
  });
}

/**
 * The Sidebar's own rectangle: the leading column, under the band the window
 * is dragged by.
 *
 * **The band is never part of it, in either chrome.** With `shown` that is
 * the title bar, spanning the whole window above both columns, and this
 * rectangle starts under it and its hairline. With `hidden` there is no bar —
 * but there are still the traffic lights, and something has to be draggable
 * around them, so the same band is the drag strip over this column and the
 * Sidebar starts under it. Being the Sidebar's own, declared as
 * `-webkit-app-region: drag` on the pane and opted out of by everything in it
 * that does something, carried the "a scrollbar inside a drag rectangle moves
 * the window" gotcha.
 *
 * The rail's floor is still about the lights (see `sidebarColumnWidth`): they
 * are drawn over this column whether or not the band belongs to it, and a rail
 * narrower than their span would put the close button on an editor.
 *
 * **The overlay is the one time this is not the column.** While the page
 * floats the expanded Sidebar over the content (`state.sidebar.overlay`), the
 * region is widened to the card it draws — the expanded width from the same
 * left edge, and the room its shadow takes — and nothing else moves: the
 * content area is still laid out from `sidebarColumnWidth`, which an overlay
 * does not change, so the editor and the Agent keep their rectangles to the
 * pixel.
 */
export function sidebarRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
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
 * Where the Sidebar's visible trailing edge is, in the window: the docked
 * column's or the rail's width, or — while it floats — the card's full width.
 *
 * The card's *full* width even while it is still growing out of the rail: a
 * tooltip placed against it is outside the card in every frame of the growth
 * rather than overtaken by it, and it is already where the edge comes to
 * rest. A tooltip is only ever about a row in this column, so this is the line
 * no tooltip may be placed across (`tooltipRect`).
 */
export function sidebarTrailingEdge(
  windowSize: LayoutSize,
  state: LayoutState,
): number {
  const column = sidebarColumnWidth(state);
  if (state.sidebar.overlay !== true) return column;
  return Math.max(
    column,
    Math.min(windowSize.width, Math.round(state.sidebar.width)),
  );
}

/**
 * Whether a pointer at `point` (window coordinates) is still somewhere the
 * floating Sidebar belongs to: on the card — the rail is its leading part —
 * or on the tooltip one of its rows raised, drawn beside it.
 *
 * Asked by the Sidebar when the pointer has left the card and the grace is
 * up (`useSidebarOverlay.ts`): a pointer that went onto the tooltip one of
 * its rows raised is still the Sidebar's. The room the shadow is drawn in is
 * *not* the card: a pointer there has left.
 */
export function sidebarOverlayHolds(
  point: { readonly x: number; readonly y: number },
  windowSize: LayoutSize,
  state: LayoutState,
  tooltip: TooltipPlacement | undefined,
): boolean {
  const view = sidebarRect(windowSize, state);
  const card: LayoutRect = {
    ...view,
    width: Math.min(view.width, Math.round(state.sidebar.width)),
  };
  if (within(point, card)) return true;
  return (
    tooltip !== undefined &&
    within(
      point,
      tooltipRect(windowSize, tooltip, sidebarTrailingEdge(windowSize, state)),
    )
  );
}

function within(
  point: { readonly x: number; readonly y: number },
  rect: LayoutRect,
): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  );
}

/**
 * The selection's own pane: the content area. Everything the selection
 * draws is laid inside this.
 */
export function contentRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  return surfaceRect(windowSize, state);
}

/**
 * The rectangle the Agents region — the Orchestrator row's board and its
 * agent — is laid into: the content area.
 *
 * Computed whether or not it is on screen, for the same reason an editor
 * is: a region shown at the size it had when it was last hidden lays
 * itself out against that size first, and a terminal reflows visibly when it
 * catches up.
 */
export function agentsRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  return contentRect(windowSize, state);
}

/** Whether a Workspace's layout tree is mounted, by its editor key. */
function hasTree(input: LayoutInput, editorKey: string): boolean {
  return (input.trees ?? []).some((one) => one.editorKey === editorKey);
}

/**
 * Where the keys go in a Workspace's tree: the page of the pane with
 * the keys on the tab on screen, while that pane holds its live
 * rendering; else the tree's own UI (a placeholder, or nothing laid out).
 */
function treeChild(input: LayoutInput, editorKey: string): ChildIdentity {
  const own = { kind: "tree", editorKey } as const;
  const tree = (input.trees ?? []).find((one) => one.editorKey === editorKey);
  const layout = tree?.layout;
  const tab = layout?.tabs[layout.active];
  if (tree === undefined || layout === undefined || tab === undefined)
    return own;
  const pane = leaves(layout).find((one) => one.id === tab.focused);
  if (pane === undefined || renderings(layout).get(pane.id)?.kind !== "live")
    return own;
  return {
    kind: "page",
    workspaceId: tree.workspaceId,
    of: pane.of,
    page: pageOf(pane),
    pane: pane.id,
  };
}

/**
 * The rectangle the conversations region is laid into: the Agents' own.
 * No Agent is drawn in it any more (each is at its pane, `PageApp`), so it
 * is never shown.
 */
export function conversationsRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  return agentsRect(windowSize, state);
}

/**
 * The rectangle the editor area — a Workspace's tree — is laid into: the
 * content area. It is computed whether or not one is on screen, because the
 * page's own states (starting, unavailable) are drawn in the same rectangle.
 */
export function workbenchRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  return contentRect(windowSize, state);
}

/**
 * Hold `value` inside `[low, high]`.
 *
 * `low` is itself held under `high` first, because the two can cross: a
 * tooltip as big as the window has no position that is both a margin in from
 * the leading edge and a margin in from the trailing one, and being inside the
 * window is the rule that matters. Without this a full-window tooltip was
 * placed at the margin and hung off the far edge by exactly that much.
 */
function clamp(value: number, low: number, high: number): number {
  return Math.max(Math.min(low, high), Math.min(value, high));
}

/**
 * The most room a tooltip may take in this window: all of it, less the margin
 * `tooltipRect` keeps from each edge.
 *
 * The box is given it as its `max-width` and `max-height`, so one that would
 * not fit wraps to this width and stops at this height as it is laid out,
 * rather than being clamped after it was measured.
 */
export function tooltipRoom(windowSize: LayoutSize): LayoutSize {
  return {
    width: Math.max(0, windowSize.width - 2 * TOOLTIP_MARGIN),
    height: Math.max(0, windowSize.height - 2 * TOOLTIP_MARGIN),
  };
}

/**
 * Where a tooltip goes: beside the row it is about, inside the window.
 *
 * Against the *window*, not the Sidebar's column, so the sentence runs out
 * over the editor the way a tooltip is supposed to, and "does it fit" is not
 * a question about a 40px column.
 *
 * **Beside the row, and never under it.** The rows are stacked, so a box under
 * one is a box over the next: the thing a person's pointer is already moving
 * towards is covered by the answer to what they just pointed at, and they have
 * to dodge it to click. Out to the side there is an editor, which is the one
 * direction in this window with room to spare. It used to be a question the
 * row answered — beside a glyph on the rail, under a line of text in the
 * expanded column — and the expanded column's answer was the one that covered
 * the next row.
 *
 * Two rules, in order:
 *
 * - **Flip** to the anchor's leading side when the trailing side has no room —
 *   not to a squeezed version of the same side. A tooltip is one rectangle
 *   with one width, and narrowing it to fit is how a sentence becomes a
 *   ribbon.
 * - **Clamp** to the window, which is the last word. A flip can still land out
 *   of bounds when the anchor is itself near an edge, and off-window is the
 *   one result that is never readable. A box too wide for either side of the
 *   row ends against the window's trailing edge, still beside the row.
 *
 * The cross-axis is the anchor's own top, clamped, so the box starts level
 * with the row and the eye has one line to follow from the mark to the words.
 * A row near the foot of the window moves the box *up* — it is the only
 * direction the clamp can move it — so nothing is ever placed below the row
 * it is about.
 *
 * **Outside the Sidebar, and never over its rows.** Given the Sidebar's
 * visible trailing edge (`column`, see `sidebarTrailingEdge`), the box starts
 * past it, whatever inside the row it is about — an Issue mark half way along
 * a row used to put its sentence over the rest of that row and the rows below.
 * There is no flip then: the leading side is the rows. Only the window's own
 * edge can bring it back over them, in a window too narrow for both.
 */
export function tooltipRect(
  windowSize: LayoutSize,
  placement: TooltipPlacement,
  column?: number,
): LayoutRect {
  const { anchor, size } = placement;
  // Never wider or taller than the window itself: everything below is
  // about *where* it goes, and a rectangle bigger than the window has no
  // position that is inside it.
  const width = Math.min(Math.round(size.width), windowSize.width);
  const height = Math.min(Math.round(size.height), windowSize.height);
  const lastX = Math.max(0, windowSize.width - width - TOOLTIP_MARGIN);
  const lastY = Math.max(0, windowSize.height - height - TOOLTIP_MARGIN);

  if (column !== undefined) {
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
  const right = anchor.x + anchor.width + TOOLTIP_GAP;
  // Flipped to the anchor's leading side when the trailing side would run
  // past the window's edge.
  const x = right > lastX ? anchor.x - TOOLTIP_GAP - width : right;
  return {
    x: clamp(x, TOOLTIP_MARGIN, lastX),
    y: clamp(anchor.y, TOOLTIP_MARGIN, lastY),
    width,
    height,
  };
}

/**
 * Which Workspace's layout tree is on screen, if any: in the editor area,
 * or as the Orchestrator's Terminal tab.
 */
export function onScreenTree(input: LayoutInput): string | undefined {
  const surface = input.state.surface;
  if (surface.kind !== "editor") return undefined;
  return hasTree(input, surface.editorKey) ? surface.editorKey : undefined;
}

/**
 * What is in the editor area as a region the keyboard can go to: what the
 * Workspace's tree it shows gives the keys to.
 */
function editorChild(input: LayoutInput): ChildIdentity | undefined {
  const treeKey = onScreenTree(input);
  return treeKey === undefined ? undefined : treeChild(input, treeKey);
}

/**
 * Which region the keys go to — by identity.
 *
 * A standing question owns the keyboard for as long as it stands; it is on top
 * of everything and taking focus out of it would leave a dialog on screen that
 * no key reaches. Otherwise it is the editor on screen, unless the selection
 * says the Agent or the Sidebar.
 */
export function keyboardChild(input: LayoutInput): ChildIdentity {
  if (input.picker) return { kind: "picker" };
  if (input.state.keyboard === "sidebar") return { kind: "sidebar" };
  if (input.state.keyboard === "agents") {
    // Only where there is one to type into. The Agents region is drawn for
    // the `agent` arrangement and for nothing else, and handing
    // the keys to a region that is not on screen is the invisible focus
    // — so anything else falls to the window's own ground, which is
    // always there.
    return agentsVisible(input.state)
      ? agentChild(input.state)
      : { kind: "shell" };
  }
  return editorChild(input) ?? { kind: "shell" };
}

/** Which of the two regions the Agent on screen is drawn in. */
function agentChild(state: LayoutState): ChildIdentity {
  return state.surface.kind === "agent"
    ? { kind: "agents" }
    : { kind: "shell" };
}

/** Whether the Agents region is drawn at all: the Orchestrator row. */
function agentsVisible(state: LayoutState): boolean {
  return state.surface.kind === "agent";
}

/**
 * The window's regions, in the order the document draws them, lowest first.
 *
 * The order is the same whatever is on screen: the window's own ground and
 * title bar, the Sidebar, the Agents, the conversations, each Workspace's
 * tree and its pages, every Editor. A Workspace whose pages are discarded
 * (`TreeEntry.discarded`) has none of its tree's regions but its
 * extensions' pages (`DISCARD_KEEPS`). The document keeps each
 * region's element where it is (moving one would reset what it holds, and
 * reload a frame in it), so the order is by kind, and it is right wherever
 * two regions on screen overlap: a Workspace's terminal is over the
 * Orchestrator's board (the Terminal tab) and under a page host's strip, an
 * Editor is over the board (the Editor tab) and under the strip.
 *
 * A region that is not on screen is still laid out — at the rectangle it
 * would have, or the content area's — and kept, hidden, while its Workspace
 * lives, so coming back to it is a move rather than a reflow.
 *
 * The Sidebar, floating (`state.sidebar.overlay`) or docked, is drawn over
 * the content by its layer (`--z-sidebar`), not by moving in this list.
 * Everything else DevHub draws over the content — a pane's popover or menu,
 * the status bar and its card, a sheet, the notices, the tooltip — is placed
 * by the document's stacking order (`--z-*`, `tokens.css`), in the layer of
 * what opened it, not by this list.
 */
export function windowRegions(input: LayoutInput): readonly LayoutChild[] {
  const { windowSize, state } = input;
  const editorRect = workbenchRect(windowSize, state);
  const children: LayoutChild[] = [
    {
      identity: { kind: "shell" },
      rect: { x: 0, y: 0, width: windowSize.width, height: windowSize.height },
      visible: true,
    },
    {
      identity: { kind: "sidebar" },
      rect: sidebarRect(windowSize, state),
      visible: true,
    },
    // The Agents draw the terminal Agents and the Orchestrator's board,
    // the conversations the GUI Agents. Both are always sized; the one
    // with the Agent on screen is drawn — and both for the Orchestrator
    // with a GUI Agent, the conversation right of the board.
    {
      identity: { kind: "agents" },
      rect: agentsRect(windowSize, state),
      visible: agentsVisible(state),
    },
    {
      identity: { kind: "conversations" },
      rect: conversationsRect(windowSize, state),
      visible: false,
    },
  ];
  // Every live Workspace's tree: the one on screen in the editor's
  // rectangle, or over the board's body (the Terminal tab); every other
  // hidden in the editor's. Its own UI first, then each page's renderer
  // over it at its live pane.
  const onScreen = onScreenTree(input);
  const pageChildren: LayoutChild[] = [];
  const treeRegions = new Map<string, LayoutChild>();
  for (const tree of input.trees ?? []) {
    const { editorKey } = tree;
    const rect = editorRect;
    const visible = editorKey === onScreen;
    // A discarded tree is laid again as soon as it is on screen, before
    // main has said it lives (a move the document foresaw).
    if (tree.discarded === true && !visible) {
      pageChildren.push(
        ...pageRegions(tree, rect, false, input).filter(
          (child) =>
            child.identity.kind === "page" &&
            DISCARD_KEEPS.has(child.identity.of),
        ),
      );
      continue;
    }
    const own: LayoutChild = {
      identity: { kind: "tree", editorKey },
      rect,
      visible,
    };
    children.push(own);
    treeRegions.set(tree.workspaceId, own);
    pageChildren.push(...pageRegions(tree, rect, visible, input));
  }
  children.push(...pageChildren);
  // Every Editor page, over its tree (after every page, so what it
  // draws is over its windows), shown with it; one whose tree is not
  // mounted hidden at the content area's size.
  for (const workspaceId of input.editors ?? []) {
    const tree = treeRegions.get(workspaceId);
    children.push({
      identity: { kind: "editor", workspaceId },
      rect: tree?.rect ?? surfaceRect(windowSize, state),
      visible: tree?.visible === true,
    });
  }
  return children;
}

/**
 * Where a tree's panes go in its rectangle: under the tab strip (drawn
 * with one tab too, so a second tab moves no pane) and inside the gap at
 * the body's left, right and bottom, each tab's by `layOutPixels` — the
 * one placement the tree's own UI draws its seams and placeholders by too.
 * A zoomed pane has the same body: the same gap and corners.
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
  return layout.tabs.map((tab, index) =>
    layOutPixels(
      tab,
      body,
      PANE_SEAM,
      dividing?.tab === index ? dividing : undefined,
    ),
  );
}

/**
 * Each page's renderer in a tree: at the pane holding its live
 * rendering, shown while the tree is, that pane's tab is the one on
 * screen and no other pane of it is zoomed; else kept, hidden, at that
 * pane's rectangle in its own tab.
 */
function pageRegions(
  tree: TreeEntry,
  rect: LayoutRect,
  treeVisible: boolean,
  input: LayoutInput,
): LayoutChild[] {
  const layout = tree.layout;
  if (layout === undefined) return [];
  const dividing =
    input.dividing?.workspaceId === tree.workspaceId
      ? input.dividing
      : undefined;
  const panes = treePanes(layout, rect, dividing);
  const rendered = renderings(layout);
  const out: LayoutChild[] = [];
  layout.tabs.forEach((tab, index) => {
    for (const pane of leaves({ tabs: [tab], active: 0 })) {
      if (rendered.get(pane.id)?.kind !== "live") continue;
      const at = panes[index]!.panes.get(pane.id);
      out.push({
        identity: {
          kind: "page",
          workspaceId: tree.workspaceId,
          of: pane.of,
          page: pageOf(pane),
          pane: pane.id,
        },
        rect: at ?? panes[index]!.panes.get(tab.zoomed ?? "") ?? rect,
        visible:
          treeVisible &&
          index === layout.active &&
          at !== undefined &&
          (tab.zoomed === undefined || tab.zoomed === pane.id),
      });
    }
  });
  // By identity, so the order is the same whatever moves: a page whose
  // pane moves to another tab is the same element.
  return out.sort((a, b) => {
    const x = regionOrder(a.identity);
    const y = regionOrder(b.identity);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

function regionOrder(identity: ChildIdentity): string {
  return identity.kind === "page"
    ? `${identity.workspaceId}\u0000${identity.of}\u0000${regionPage(identity)}`
    : identity.kind;
}

/**
 * What a page's region is keyed by: it stays mounted, and in its place
 * among the regions, while this stays. Its page, which keeps its renderer
 * whatever pane draws it — except a browser's: a tab's page (its view)
 * is main's, laid to the slot (`browserPlaces.ts`), not the region's, and what
 * the region draws is its pane's chrome (the tab strip, the toolbar) round
 * whichever tab the pane shows. So it is the pane's, and showing another
 * tab changes only which page is laid in its slot.
 */
export function regionPage(
  identity: Extract<ChildIdentity, { readonly kind: "page" }>,
): string {
  return identity.of === "browser" ? identity.pane : identity.page;
}

/**
 * The key a region is mounted, registered and marked by
 * (`data-region-key`), and its status items are kept by (`statusPage`).
 */
/**
 * A page region's key read back (`regionKey`): its Workspace, its kind and
 * what names it (a browser view's pane, any other page's id). Anything else
 * (`agents`, a side page's `status:` card, a window's own page) is none.
 */
export function pageRegionOfKey(key: string):
  | {
      readonly workspaceId: string;
      readonly of: PageKind;
      readonly page: string;
    }
  | undefined {
  const match = /^page:([^:]+):([^:]+):(.+)$/u.exec(key);
  const of = match?.[2];
  if (match === null || of === undefined) return undefined;
  if (!(PAGE_KINDS as readonly string[]).includes(of))
    throw new Error(`${key} is a page of no kind DevHub has`);
  return {
    workspaceId: match[1] ?? "",
    of: of as PageKind,
    page: match[3] ?? "",
  };
}

export function regionKey(identity: ChildIdentity): string {
  switch (identity.kind) {
    case "tree":
      return `tree:${identity.editorKey}`;
    case "page":
      return `page:${identity.workspaceId}:${identity.of}:${regionPage(identity)}`;
    case "editor":
      return `${identity.kind}:${identity.workspaceId}`;
    default:
      return identity.kind;
  }
}

/** What is laid under a strip `chromeHeight` tall: the rest, the full width. */
export function belowChrome(
  slot: LayoutRect,
  chromeHeight: number,
): LayoutRect {
  const top = Math.min(slot.height, Math.max(0, chromeHeight));
  return {
    x: slot.x,
    y: slot.y + top,
    width: slot.width,
    height: Math.max(0, slot.height - top),
  };
}
