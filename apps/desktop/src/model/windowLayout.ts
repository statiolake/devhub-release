/**
 * Where everything in the window is, decided in one place.
 *
 * The window is one document (`docs/window-and-pages.md`): the Sidebar, the
 * title bar, the Agents, the conversations, every Workspace's terminal, its
 * right area and its Editor are regions of the shell page, each laid at a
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
import { BOARD_DEFAULT_SHARE } from "./appModel.js";
import {
  placeSide,
  placeSideBelow,
  type SidePlacement,
  type SideTab,
} from "./sideArea.js";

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
 * The line between the content area and the title bar above it.
 *
 * The Sidebar's trailing hairline is *not* here: every pane is `border-box`,
 * so the Sidebar's border is inside its width and the content area starts at
 * exactly the width the Sidebar was given. The bar's is, because it is drawn
 * on the content area's own top edge — the one place a border adds to an
 * offset rather than being absorbed by one. (Measured against the page: with
 * the bar shown the hole starts at y 33, not 32.)
 */
const HAIRLINE = 1;
/**
 * A seam's width in the layout: its line, and nothing else.
 *
 * Every divider between two areas — the editor and a split's Agent, the
 * Agent and its right area, the Orchestrator's board and its conversation —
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
const SPLIT_DIVIDER = SEAM_LINE;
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
 * the room its shadow takes (`--sidebar-overlay-elevation` in
 * `sidebarPage.css` is held to it by a test); a press in that room closes the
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
 * editor on screen" and they are different states of the page, and `split`
 * is an editor that is on screen *beside* something else. The page used to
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
  /** An editor area and an Agent's pane, split at `ratio` of the area. */
  | {
      readonly kind: "split";
      readonly editorKey: string;
      readonly ratio: number;
    }
  /** An Agent over the whole area: the editor areas stay built, none shown. */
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
export type KeyboardHalf =
  | "editor"
  | "agents"
  | "sidebar"
  /** The Agent's terminal, beside it (`model/agentTerminal.ts`). */
  /**
   * The right area beside the Agent (`model/sideArea.ts`), by its
   * Workspace: its terminal, its browser's page, or its own chrome — the
   * tab strip and the browser's toolbar, while the address is typed, or
   * the strip's empty state.
   */
  | {
      readonly side: string;
      readonly part: "terminal" | "page" | "chrome";
    };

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
  /**
   * The Orchestrator board's share of the Agents area
   * (`BOARD_DEFAULT_SHARE`); absent: the default.
   */
  readonly boardShare?: number;
  /**
   * The right area drawn beside the full Agent `surface` shows: its
   * Workspace, the share of the content width it takes, which tab is in
   * front, and the Workspace's terminal on the ターミナル tab (by editor
   * key: the same terminal the Workspace's row shows full). Absent is no
   * right area: hidden, or no full Agent on screen.
   * See `model/sideArea.ts`.
   */
  readonly side?: {
    readonly workspaceId: string;
    readonly share: number;
    readonly tab: SideTab;
    readonly terminalKey?: string;
  };
  /**
   * The Agent on screen is a GUI Agent, whose conversation the
   * conversations region draws rather than the Agents region: over the
   * Agents' whole rectangle (`whole`), or right of the Orchestrator's
   * board, which the Agents region goes on drawing (`beside-board`).
   * Absent, the Agents region is the Agent's: a terminal Agent, the board
   * alone, or none.
   */
  readonly conversation?: "whole" | "beside-board";
  /**
   * The Orchestrator's board is on its Terminal tab: this Workspace's
   * editor area (its terminal page, by editor key — the Orchestrator
   * row's own Workspace) is laid over the board's body, under the tabs
   * the Agents view goes on drawing (`boardTerminalRect`). Only with an
   * `agent` surface, which is what the Orchestrator row is; absent is the
   * board.
   */
  readonly boardTerminal?: string;
  /**
   * The Orchestrator's board is on its Editor tab: this Workspace's Editor
   * page (by Workspace id — the Orchestrator row's own) is laid where the
   * Terminal tab lays its terminal (`boardTerminalRect`). Only with an
   * `agent` surface; absent is not.
   */
  readonly boardEditor?: string;
}

export interface LayoutInput {
  readonly windowSize: LayoutSize;
  readonly state: LayoutState;
  /** Whether a question is standing: it covers the window. */
  readonly picker: boolean;
  /**
   * Every Workspace's terminal that is mounted, by its Workspace's editor
   * key, drawn in the editor's rectangle — the whole content area, or a
   * split's left half (`docs/terminal-mode.md`). Absent is none.
   */
  readonly workspaceTerminals?: readonly string[];
  /**
   * Every Workspace whose right area is mounted, by Workspace id: its
   * chrome, and its browser's pages. Absent is none.
   */
  readonly sides?: readonly string[];
  /**
   * Every Workspace whose Editor is mounted (the right area's エディタ tab,
   * `docs/editor.md`), by Workspace id. Absent is none.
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
  /** A Workspace's editor area: its terminal page (`docs/terminal-mode.md`). */
  | { readonly kind: "workspaceTerminal"; readonly editorKey: string }
  /**
   * A Workspace's right area's own chrome: the tab strip, the browser's
   * toolbar and what it says, the terminal's empty state.
   */
  | { readonly kind: "side"; readonly workspaceId: string }
  /** The tab in front in a Workspace's browser: somebody else's page. */
  | { readonly kind: "browserPage"; readonly workspaceId: string }
  /** A Workspace's Editor, on the right area's エディタ tab. */
  | { readonly kind: "editor"; readonly workspaceId: string }
  /** A standing question, over everything. */
  | { readonly kind: "picker" };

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
  const bar = state.titleBar === "shown" ? TITLE_BAR_HEIGHT + HAIRLINE : 0;
  const x = sidebarColumnWidth(state);
  return {
    x,
    y: bar,
    width: Math.max(0, windowSize.width - x),
    height: Math.max(0, windowSize.height - bar),
  };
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
  const band =
    state.titleBar === "shown" ? TITLE_BAR_HEIGHT + HAIRLINE : TITLE_BAR_HEIGHT;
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
 * Where the Agent and its terminal go in the window, when one is shown.
 *
 * The terminal is only ever on screen with its Agent, so where it goes is
 * where the Agent is. A full Agent gives it its share of the content area
 * (`surfaceRect`) on the right; a split's Agent — the right half — gives it
 * its share of that half's height at the bottom, the editor keeping the whole
 * left half. Either way the seam is the editor/Agent split's own: its one
 * pixel of line (`SEAM_LINE`).
 * The Workspace's own area (the editor surface) is its pages, filling the
 * whole of it: no seam. With nothing in the
 * content area — starting, an editor being rebuilt, a folder that is gone —
 * the page's own state fills the whole of it, and the terminal waits hidden
 * rather than framing an empty room.
 */
export function terminalPlacement(
  windowSize: LayoutSize,
  state: LayoutState,
): SidePlacement | undefined {
  const extent = terminalExtent(windowSize, state);
  if (extent === undefined || state.side === undefined) return undefined;
  if (state.surface.kind === "editor") {
    return { content: extent, terminal: extent, seam: { ...extent, width: 0 } };
  }
  return (terminalStacked(state) ? placeSideBelow : placeSide)(
    extent,
    state.side.share,
    SPLIT_DIVIDER,
  );
}

/**
 * What the terminal shares with its Agent — the rectangle its divider's share
 * is a share of: the whole content area beside a full Agent, a split's right
 * half under its Agent. Nothing when no terminal is on screen.
 */
export function terminalExtent(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect | undefined {
  if (state.side === undefined) return undefined;
  if (state.surface.kind === "agent" || state.surface.kind === "editor")
    return surfaceRect(windowSize, state);
  return undefined;
}

/** Whether the terminal on screen is under its Agent rather than right of it. */
export function terminalStacked(state: LayoutState): boolean {
  return state.surface.kind === "split";
}

/**
 * The selection's own pane: the content area, less the terminal right of a
 * full Agent. Everything the selection draws — the editor, the Agent, the
 * two side by side — is laid inside this; a split's terminal is inside the
 * Agent's half instead (`agentsRect`).
 */
export function contentRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const placement =
    state.surface.kind === "agent"
      ? terminalPlacement(windowSize, state)
      : undefined;
  return placement?.content ?? surfaceRect(windowSize, state);
}

/** The seam between the Agent and its terminal. */
export function terminalSeam(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect | undefined {
  return state.surface.kind === "editor"
    ? undefined
    : terminalPlacement(windowSize, state)?.seam;
}

/**
 * The rectangle the Agents region is laid into.
 *
 * The whole content area when an Agent covers it (less its terminal on the
 * right), and the trailing share of it when one is open beside its editor —
 * the editor's rectangle, the seam, and then this, less its terminal at
 * the bottom.
 *
 * Computed whether or not an Agent is on screen, for the same reason an
 * editor is: a region shown at the size it had when it was last hidden lays
 * itself out against that size first, and a terminal reflows visibly when it
 * catches up.
 */
export function agentsRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  if (state.surface.kind !== "split") return contentRect(windowSize, state);
  return (
    terminalPlacement(windowSize, state)?.content ??
    splitAgentHalf(windowSize, state)
  );
}

/**
 * The board's trailing seam: its hairline, the board's own last pixel, and
 * nothing else (`SEAM_LINE`).
 */
export const BOARD_SEAM = SEAM_LINE;

/** The board keeps this much at least: its tabs and a column of the graph. */
export const BOARD_MIN_WIDTH = 380;
/** The conversation keeps this much at least: its composer stays usable. */
export const CONVERSATION_MIN_WIDTH = 320;

/**
 * The board's width in an Agents area `width` wide, at `share` of it: the
 * same `clamp()` as `.orchestrator-board`'s CSS — at least
 * `BOARD_MIN_WIDTH`, at most all but `CONVERSATION_MIN_WIDTH`.
 */
export function orchestratorBoardWidth(
  width: number,
  share: number = BOARD_DEFAULT_SHARE,
): number {
  return Math.round(
    Math.max(
      BOARD_MIN_WIDTH,
      Math.min(width * share, width - CONVERSATION_MIN_WIDTH),
    ),
  );
}

/**
 * `.orchestrator-board-header`'s height in `shell/agents/orchestrator.css`
 * (border-box, its hairline inside): the tabs the Terminal tab's terminal is
 * laid under.
 */
export const ORCHESTRATOR_BOARD_HEADER = 38;

/**
 * Where the Orchestrator's Terminal tab lays its Workspace's terminal: the
 * board's body — under its header, inside its trailing hairline, so the tabs
 * above and the seam beside it are the board's as ever.
 */
export function boardTerminalRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const agents = agentsRect(windowSize, state);
  const board = Math.min(
    agents.width,
    orchestratorBoardWidth(agents.width, state.boardShare),
  );
  return {
    x: agents.x,
    y: agents.y + ORCHESTRATOR_BOARD_HEADER,
    // Short of the board's seam (`.orchestrator-board-divider`, its one
    // pixel), so the line is drawn on this tab too, flush against both.
    width: Math.max(0, board - BOARD_SEAM),
    height: Math.max(0, agents.height - ORCHESTRATOR_BOARD_HEADER),
  };
}

/** Whether a Workspace's Editor page is on screen as the Editor tab. */
function editorOnBoard(input: LayoutInput): string | undefined {
  const id = input.state.boardEditor;
  return id !== undefined &&
    input.state.surface.kind === "agent" &&
    (input.editors ?? []).includes(id)
    ? id
    : undefined;
}

/** Whether a Workspace's terminal page is on screen as the Terminal tab. */
function onBoard(input: LayoutInput): string | undefined {
  const key = input.state.boardTerminal;
  return key !== undefined &&
    input.state.surface.kind === "agent" &&
    (input.workspaceTerminals ?? []).includes(key)
    ? key
    : undefined;
}

/**
 * The rectangle the conversations region is laid into: the Agents' own, or
 * the part of it right of the Orchestrator's board.
 */
export function conversationsRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const agents = agentsRect(windowSize, state);
  if (state.conversation !== "beside-board") return agents;
  const board = Math.min(
    agents.width,
    orchestratorBoardWidth(agents.width, state.boardShare),
  );
  return { ...agents, x: agents.x + board, width: agents.width - board };
}

/** A split's whole right half: the Agent, and its terminal under it if any. */
function splitAgentHalf(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const surface = contentRect(windowSize, state);
  const editor = workbenchRect(windowSize, state);
  const x = editor.x + editor.width + SPLIT_DIVIDER;
  return {
    ...surface,
    x,
    width: Math.max(0, surface.x + surface.width - x),
  };
}

/**
 * The rectangle the editor area is laid into.
 *
 * The whole content area, or the leading share of it when an Agent is beside
 * it. It is computed whether or not an editor is on screen, because the
 * page's own states (starting, unavailable) are drawn in the same rectangle.
 */
export function workbenchRect(
  windowSize: LayoutSize,
  state: LayoutState,
): LayoutRect {
  const surface = contentRect(windowSize, state);
  if (state.surface.kind !== "split") return surface;
  const available = Math.max(0, surface.width - SPLIT_DIVIDER);
  return {
    ...surface,
    width: Math.max(0, Math.round(available * state.surface.ratio)),
  };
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
 * Which Workspace's terminal is on screen, if any: in the editor area, or
 * as the Orchestrator's Terminal tab.
 */
export function onScreenWorkspaceTerminal(
  input: LayoutInput,
): string | undefined {
  const surface = input.state.surface;
  if (surface.kind === "agent") return onBoard(input);
  if (surface.kind !== "editor" && surface.kind !== "split") return undefined;
  return (input.workspaceTerminals ?? []).includes(surface.editorKey)
    ? surface.editorKey
    : undefined;
}

/**
 * What is in the editor area as a region the keyboard can go to: the
 * Workspace's terminal it shows.
 */
function editorChild(input: LayoutInput): ChildIdentity | undefined {
  const boardEditor = editorOnBoard(input);
  if (boardEditor !== undefined)
    return { kind: "editor", workspaceId: boardEditor };
  const terminalKey = onScreenWorkspaceTerminal(input);
  return terminalKey === undefined
    ? undefined
    : { kind: "workspaceTerminal", editorKey: terminalKey };
}

/**
 * Which region the keys go to — by identity.
 *
 * A standing question owns the keyboard for as long as it stands; it is on top
 * of everything and taking focus out of it would leave a dialog on screen that
 * no key reaches. Otherwise it is the editor on screen, unless the selection
 * says the Agent, the Sidebar or the right area.
 */
export function keyboardChild(input: LayoutInput): ChildIdentity {
  if (input.picker) return { kind: "picker" };
  if (input.state.keyboard === "sidebar") return { kind: "sidebar" };
  const keyboard = input.state.keyboard;
  if (typeof keyboard === "object") {
    // Only a right area that is on screen, in the tiling that is drawn,
    // and only the part of it that is there: a terminal that is mounted,
    // the browser's page on its tab. Anything else falls to the area's
    // own chrome, or to what the selection would have had.
    const side = input.state.side;
    const placed =
      side !== undefined &&
      side.workspaceId === keyboard.side &&
      (input.sides ?? []).includes(keyboard.side) &&
      terminalPlacement(input.windowSize, input.state) !== undefined;
    if (placed) {
      if (
        keyboard.part === "terminal" &&
        side.tab === "terminal" &&
        side.terminalKey !== undefined &&
        (input.workspaceTerminals ?? []).includes(side.terminalKey)
      ) {
        return { kind: "workspaceTerminal", editorKey: side.terminalKey };
      }
      if (keyboard.part === "page" && side.tab === "browser") {
        return { kind: "browserPage", workspaceId: keyboard.side };
      }
      if (
        keyboard.part === "page" &&
        side.tab === "editor" &&
        (input.editors ?? []).includes(keyboard.side)
      ) {
        return { kind: "editor", workspaceId: keyboard.side };
      }
      return { kind: "side", workspaceId: keyboard.side };
    }
    const editor = editorChild(input);
    if (editor !== undefined && input.state.surface.kind !== "agent") {
      return editor;
    }
    return agentsVisible(input.state)
      ? agentChild(input.state)
      : { kind: "shell" };
  }
  if (input.state.keyboard === "agents") {
    // Only where there is one to type into. An Agent is drawn for an
    // `agent` or a `split` arrangement and for nothing else, and handing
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
  return state.conversation === undefined
    ? { kind: "agents" }
    : { kind: "conversations" };
}

/** Whether an Agent is drawn at all: over the content area, or beside it. */
function agentsVisible(state: LayoutState): boolean {
  return state.surface.kind === "agent" || state.surface.kind === "split";
}

/**
 * The window's regions, in the order the document draws them, lowest first.
 *
 * The order is the same whatever is on screen: the window's own ground and
 * title bar, the Sidebar, the Agents, the conversations, every right area's
 * chrome, every Workspace's terminal, every Editor. The document keeps each
 * region's element where it is (moving one would reset what it holds, and
 * reload a frame in it), so the order is by kind, and it is right wherever
 * two regions on screen overlap: a Workspace's terminal is over the
 * Orchestrator's board (the Terminal tab) and under a right area's strip, an
 * Editor is over the board (the Editor tab) and under the strip.
 *
 * A region that is not on screen is still laid out — at the rectangle it
 * would have, or the content area's — and kept, hidden, so coming back to it
 * is a move rather than a reflow.
 *
 * The floating Sidebar (`state.sidebar.overlay`) is drawn over the content by
 * its tier (`--z-sidebar`), not by moving in this list. Everything else
 * DevHub draws over the content — a popover, a menu, a sheet, the notices,
 * the tooltip — is above every region by the document's stacking order
 * (`--z-*`, `tokens.css`), not by this list.
 */
export function windowRegions(input: LayoutInput): readonly LayoutChild[] {
  const { windowSize, state } = input;
  const editorRect = workbenchRect(windowSize, state);
  const placement = terminalPlacement(windowSize, state);
  const side = state.side;
  const strip = Math.min(placement?.terminal.height ?? 0, SIDE_STRIP_HEIGHT);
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
      visible: agentsVisible(state) && state.conversation !== "whole",
    },
    {
      identity: { kind: "conversations" },
      rect: conversationsRect(windowSize, state),
      visible: agentsVisible(state) && state.conversation !== undefined,
    },
  ];
  // Every right area that is mounted: its chrome over the whole slot — on
  // ブラウザ the browser's page is placed under the slot it leaves below
  // its toolbar (`shell/side/webviewLayer.ts`). The one on screen shown,
  // every other hidden at the content area's size.
  for (const workspaceId of input.sides ?? []) {
    const shown = placement !== undefined && side?.workspaceId === workspaceId;
    children.push({
      identity: { kind: "side", workspaceId },
      rect: shown ? placement.terminal : surfaceRect(windowSize, state),
      visible: shown,
    });
  }
  // Every Workspace's terminal: the one on screen in the editor's
  // rectangle, over the board's body (the Terminal tab) or under a right
  // area's strip (its ターミナル tab); every other hidden in the editor's.
  const onScreen = onScreenWorkspaceTerminal(input);
  const boardKey = onBoard(input);
  const sideKey =
    placement !== undefined &&
    side?.tab === "terminal" &&
    side.terminalKey !== undefined &&
    (input.workspaceTerminals ?? []).includes(side.terminalKey)
      ? side.terminalKey
      : undefined;
  for (const editorKey of input.workspaceTerminals ?? []) {
    const identity = { kind: "workspaceTerminal", editorKey } as const;
    if (editorKey === sideKey && placement !== undefined) {
      children.push({
        identity,
        rect: belowChrome(placement.terminal, strip),
        visible: true,
      });
    } else if (editorKey === boardKey) {
      children.push({
        identity,
        rect: boardTerminalRect(windowSize, state),
        visible: true,
      });
    } else {
      children.push({
        identity,
        rect: editorRect,
        visible:
          editorKey === onScreen &&
          boardKey === undefined &&
          placement === undefined,
      });
    }
  }
  // Every Editor: the one on the エディタ tab on screen under the strip, or
  // the one on the Orchestrator's Editor tab over the board's body as the
  // Terminal tab's terminal is; every other hidden at the content area's
  // size.
  const boardEditor = editorOnBoard(input);
  for (const workspaceId of input.editors ?? []) {
    const shown =
      placement !== undefined &&
      side?.workspaceId === workspaceId &&
      side.tab === "editor";
    const onTheBoard = boardEditor === workspaceId;
    children.push({
      identity: { kind: "editor", workspaceId },
      rect: onTheBoard
        ? boardTerminalRect(windowSize, state)
        : shown
          ? belowChrome(placement.terminal, strip)
          : surfaceRect(windowSize, state),
      visible: shown || onTheBoard,
    });
  }
  return children;
}

/**
 * The right area's tab strip (ターミナル, ブラウザ): `.side-strip` in
 * `shell/side/side.css`, as tall as the Orchestrator board's
 * (`ORCHESTRATOR_BOARD_HEADER`), which it is drawn like.
 */
export const SIDE_STRIP_HEIGHT = 38;

/**
 * What a right area's terminal or browser page is laid into: the slot under
 * the area's own chrome, the full width.
 */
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
