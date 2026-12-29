/**
 * A view's news (`ipc/terminalControl.ts`) as the grid painter takes it
 * (`../../grid/painter.ts`): the grid, filling the surface with the rows under the screen beneath it (`VtFrame.below`, shown as the
 * wheel rests between rows),
 * its styles as the grid's styles, and what DevHub draws over its cells
 * (its selection, the hovered link).
 *
 * Pure: the surface's display (`display.ts`) owns the painter.
 */

import { sameJson } from "../../../model/jsonValue";
import {
  BELOW_ROWS,
  type ControlToPage,
  type PaneModes,
  type VtCursor,
  type VtFrame,
  type VtRow,
  type VtStyle,
} from "../../../ipc/terminalControl";
import { fadedInto } from "../../grid/painter";
import {
  initialGridState,
  NO_CHANGES,
  type HlAttr,
  type GridChanges,
  type GridView,
  type DefaultColours,
} from "../../grid/state";
import type { UnderlineKind } from "../../grid/strokes";
import type { CellSpan } from "../../../model/terminalSelection";

/** The engine's number for an underline (`VtStyle.underline`). */
const UNDERLINES: Readonly<Record<number, UnderlineKind>> = {
  1: "underline",
  2: "underdouble",
  3: "undercurl",
  4: "underdotted",
  5: "underdashed",
};

/**
 * A terminal's style as a grid style. `defaults` are the terminal's own
 * colours, which hidden and faint text are drawn against.
 */
export function hlOf(style: VtStyle, defaults: OwnColours): HlAttr {
  const hl: { -readonly [K in keyof HlAttr]: HlAttr[K] } = {};
  if (style.fg !== undefined) hl.foreground = style.fg;
  if (style.bg !== undefined) hl.background = style.bg;
  if (style.bold === true) hl.bold = true;
  if (style.italic === true) hl.italic = true;
  if (style.inverse === true) hl.reverse = true;
  if (style.strikethrough === true) hl.strikethrough = true;
  const underline =
    style.underline !== undefined ? UNDERLINES[style.underline] : undefined;
  if (underline !== undefined) hl[underline] = true;
  const ground = style.bg ?? defaults.background;
  // Faint (SGR 2): the ink half way to its ground, as terminals draw it.
  if (style.faint === true)
    hl.foreground = fadedInto(style.fg ?? defaults.foreground, ground, 50);
  // Hidden (SGR 8): ink the colour of its ground.
  if (style.invisible === true) hl.foreground = ground;
  return hl;
}

export interface TerminalView extends GridView {
  cols: number;
  rows: number;
  /** As the engine drew them (`VtFrame.below`, at most `BELOW_ROWS`). */
  below: number;
  cursor: VtCursor | undefined;
  /** The modes the page encodes input by; absent until the first frame. */
  modes: PaneModes | undefined;
  /**
   * What DevHub draws over the cells of its own: its selection
   * (`selection.ts`) and the link under the pointer, underlined (`links.ts`).
   */
  marks: ViewMarks | undefined;
  /** The cells' OSC 8 link ids (`VtRow.links`), row-major; 0 none. */
  linkIds: Uint32Array | undefined;
  /** The link ids' URIs, as the frames last named them. */
  readonly linkUris: Map<number, string>;
  /** The rows that go on in the next (`VtRow.wrapped`). */
  readonly wrapped: Set<number>;
  /** Cells drawn in another look (a selection), and their own hl. */
  readonly overrides: Map<number, number>;
  /** The selection's colour (the theme's selection), and the find bar's matches'. */
  colors: MarkColors;
  /** The engine's style ids, and the marks' looks, as highlights of the one table. */
  readonly hlIds: Map<string, number>;
}

/** DevHub's own marks on the terminal (`setMarks`). */
export interface ViewMarks {
  readonly selection: readonly CellSpan[];
  /** What the find bar found, and which of it is current. */
  readonly found: readonly CellSpan[];
  readonly current: readonly CellSpan[];
  readonly underline: readonly CellSpan[];
}

/** What DevHub's marks are drawn in (`colorsOf`). */
export interface MarkColors {
  readonly selection: number;
  readonly found: number;
  readonly current: number;
  /** The text of the current match. */
  readonly currentText: number;
}

/** The colours a terminal is drawn in where nothing says another. */
type OwnColours = Omit<DefaultColours, "special">;

/** What a cell with no colours of its own is drawn in. */
export const defaultsOf = ({
  foreground,
  background,
}: OwnColours): DefaultColours => ({
  foreground,
  background,
  special: foreground,
});

export function newTerminalView(colors: MarkColors & OwnColours): TerminalView {
  return {
    state: initialGridState(defaultsOf(colors)),
    cols: 0,
    rows: 0,
    below: 0,
    cursor: undefined,
    modes: undefined,
    marks: undefined,
    linkIds: undefined,
    linkUris: new Map(),
    wrapped: new Set(),
    overrides: new Map(),
    colors,
    hlIds: new Map(),
  };
}

function hlId(view: TerminalView, key: string): number {
  let hl = view.hlIds.get(key);
  if (hl === undefined) {
    hl = view.hlIds.size + 1;
    view.hlIds.set(key, hl);
  }
  return hl;
}

/** The name an engine's style has in `hlIds`. */
const styleKey = (styleId: number): string => `style:${String(styleId)}`;

/** The engine's frame into the grid. */
function applyFrame(view: TerminalView, frame: VtFrame): void {
  for (const [styleId, style] of frame.styles)
    view.state.hl.set(
      hlId(view, styleKey(styleId)),
      hlOf(style, view.state.defaults),
    );
  let { grid } = view.state;
  // The screen's rows, and the rows under it.
  const height = frame.rows + BELOW_ROWS;
  if (
    grid === undefined ||
    grid.width !== frame.cols ||
    grid.height !== height
  ) {
    const size = frame.cols * height;
    grid = {
      width: frame.cols,
      height,
      chars: new Array<string>(size).fill(" "),
      hls: new Int32Array(size),
      dirty: new Set(),
    };
    view.state.grid = grid;
    for (let row = 0; row < height; row++) grid.dirty.add(row);
    view.linkIds = undefined;
    view.below = 0;
    view.wrapped.clear();
    view.overrides.clear();
  }
  if (frame.links !== undefined)
    for (const [link, uri] of frame.links) view.linkUris.set(link, uri);
  const overrides = view.overrides;
  // At the bottom nothing is under the screen: what was is blanked.
  const blank =
    frame.back === 0 && view.below > 0
      ? Array.from(
          { length: view.below },
          (_, i): VtRow => ({
            y: frame.rows + i,
            cells: new Array<string>(frame.cols).fill(" "),
            styles: new Uint32Array(frame.cols),
          }),
        )
      : [];
  if (frame.below !== undefined) view.below = frame.below.length;
  else if (frame.back === 0) view.below = 0;
  const below = (frame.below ?? []).filter((row) => row.y >= frame.rows);
  for (const row of [...frame.dirty, ...blank, ...below]) {
    if (row.y >= grid.height) continue;
    const at = row.y * grid.width;
    // The row is the engine's again: what was drawn over it is redrawn.
    for (let x = 0; x < grid.width; x++) overrides.delete(at + x);
    if (row.links !== undefined || view.linkIds !== undefined) {
      view.linkIds ??= new Uint32Array(grid.width * grid.height);
      for (let x = 0; x < grid.width; x++)
        view.linkIds[at + x] = row.links?.[x] ?? 0;
    }
    if (row.wrapped === true) view.wrapped.add(row.y);
    else view.wrapped.delete(row.y);
    for (let x = 0; x < grid.width && x < row.cells.length; x++) {
      grid.chars[at + x] = row.cells[x];
      const styleId = row.styles[x];
      grid.hls[at + x] =
        styleId === 0 ? 0 : (view.hlIds.get(styleKey(styleId)) ?? 0);
    }
    grid.dirty.add(row.y);
  }
}

/** Fold one message into the view; what the painter has to redraw. */
export function applyView(
  view: TerminalView,
  message: ControlToPage,
): GridChanges {
  switch (message.kind) {
    case "layout":
      view.cols = message.cols;
      view.rows = message.rows;
      return { whole: true, scrolled: 0 };
    case "pane":
      applyFrame(view, message.frame);
      if (view.marks !== undefined) drawMarks(view);
      view.cursor = message.frame.cursor;
      view.modes = message.modes;
      return { whole: false, scrolled: message.frame.scrolled ?? 0 };
    case "failure":
    case "clipboard":
    case "found":
    case "ended":
      return NO_CHANGES;
  }
}

/** The cells drawn over put back to their own look. */
function undraw(view: TerminalView): void {
  const { grid } = view.state;
  if (grid === undefined) return;
  for (const [cell, hl] of view.overrides) {
    grid.hls[cell] = hl;
    grid.dirty.add(Math.floor(cell / grid.width));
  }
  view.overrides.clear();
}

/**
 * A highlight drawn over another: its ink and attributes, on `ground`. One
 * per pair, made the first time it is asked for.
 */
function over(
  view: TerminalView,
  hl: number,
  ground: number | undefined,
  underline: boolean,
  ink: number | undefined,
): number {
  const id = hlId(
    view,
    `over:${String(ground)}:${underline ? "u" : ""}${String(ink)}:${String(hl)}`,
  );
  const base = view.state.hl.get(hl) ?? {};
  view.state.hl.set(
    id,
    ground === undefined
      ? { ...base, ...(underline ? { underline: true } : {}) }
      : {
          ...base,
          reverse: false,
          background: ground,
          ...(base.reverse === true
            ? { foreground: base.background ?? view.state.defaults.background }
            : {}),
          ...(ink === undefined ? {} : { foreground: ink }),
          ...(underline ? { underline: true } : {}),
        },
  );
  return id;
}

/**
 * DevHub's own selection, the find bar's matches and the hovered link's
 * underline: drawn over the cells in their colours, cell for cell. Empty spans take them away.
 */
export function setMarks(view: TerminalView, marks: ViewMarks): void {
  if (sameJson(view.marks ?? null, marks)) return;
  view.marks = Object.values(marks).every(
    (spans: readonly CellSpan[]) => spans.length === 0,
  )
    ? undefined
    : marks;
  drawMarks(view);
}

function drawMarks(view: TerminalView): void {
  const marks = view.marks;
  const { grid } = view.state;
  undraw(view);
  if (marks === undefined || grid === undefined) return;
  const grounds = new Map<number, number>();
  const underlined = new Set<number>();
  const each = (spans: readonly CellSpan[], fn: (cell: number) => void) => {
    for (const { row, col0, col1 } of spans) {
      if (row < 0 || row >= grid.height) continue;
      for (let x = Math.max(0, col0); x < col1 && x < grid.width; x++)
        fn(row * grid.width + x);
    }
  };
  const { colors } = view;
  const inks = new Map<number, number>();
  each(marks.found, (cell) => grounds.set(cell, colors.found));
  each(marks.selection, (cell) => grounds.set(cell, colors.selection));
  each(marks.current, (cell) => {
    grounds.set(cell, colors.current);
    inks.set(cell, colors.currentText);
  });
  each(marks.underline, (cell) => underlined.add(cell));
  for (const cell of new Set([...grounds.keys(), ...underlined])) {
    const own = view.overrides.get(cell) ?? grid.hls[cell];
    view.overrides.set(cell, own);
    grid.hls[cell] = over(
      view,
      own,
      grounds.get(cell),
      underlined.has(cell),
      inks.get(cell),
    );
    grid.dirty.add(Math.floor(cell / grid.width));
  }
}
