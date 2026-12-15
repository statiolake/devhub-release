/**
 * A view's news (`ipc/terminalControl.ts`) as the grid painter takes it
 * (`../../grid/painter.ts`): the terminal's one grid, filling the surface,
 * its styles as the grid's styles, and what DevHub draws over its cells
 * (its selection, the hovered link).
 *
 * Pure: the surface (`ControlTerminalSurface.tsx`) owns the painter.
 */

import type {
  ControlToPage,
  CopySpan,
  PaneModes,
  VtCursor,
  VtFrame,
  VtStyle,
} from "../../../ipc/terminalControl";
import { mixColors } from "../../grid/painter";
import { CONTROL_Z } from "./stacking";
import {
  emptyChanges,
  initialGridState,
  type GridBox,
  type HlAttr,
  type GridState,
  type GridChanges,
} from "../../grid/state";

const UNDERLINES: Readonly<Record<number, keyof HlAttr>> = {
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
export function hlOf(
  style: VtStyle,
  defaults: { readonly foreground: number; readonly background: number },
): HlAttr {
  const hl: { -readonly [K in keyof HlAttr]: HlAttr[K] } = {};
  if (style.fg !== undefined) hl.foreground = style.fg;
  if (style.bg !== undefined) hl.background = style.bg;
  if (style.bold === true) hl.bold = true;
  if (style.italic === true) hl.italic = true;
  if (style.inverse === true) hl.reverse = true;
  if (style.strikethrough === true) hl.strikethrough = true;
  const underline =
    style.underline !== undefined ? UNDERLINES[style.underline] : undefined;
  if (underline !== undefined)
    (hl as Record<string, unknown>)[underline] = true;
  const ground = style.bg ?? defaults.background;
  // Faint (SGR 2): the ink half way to its ground, as terminals draw it.
  if (style.faint === true)
    hl.foreground = mixColors(style.fg ?? defaults.foreground, ground, 50);
  // Hidden (SGR 8): ink the colour of its ground.
  if (style.invisible === true) hl.foreground = ground;
  return hl;
}

/** The terminal's grid in the painter. */
export const GRID = 1;

export interface TerminalView {
  readonly state: GridState;
  cols: number;
  rows: number;
  cursor: VtCursor | undefined;
  /** The modes the page encodes input by; absent until the first frame. */
  modes: PaneModes | undefined;
  /**
   * What DevHub draws over the cells of its own: its selection
   * (`selection.ts`) and the link under the pointer, underlined (`links.ts`).
   */
  marks: Marks | undefined;
  /** The cells' OSC 8 link ids (`VtRow.links`), row-major; 0 none. */
  linkIds: Uint32Array | undefined;
  /** The link ids' URIs, as the frames last named them. */
  readonly linkUris: Map<number, string>;
  /** The rows that go on in the next (`VtRow.wrapped`). */
  readonly wrapped: Set<number>;
  /** Cells drawn in another look (a selection), and their own hl. */
  readonly overrides: Map<number, number>;
  /** The selection's colour (the theme's selection). */
  selection: number;
  /** The engine's style ids, and the marks' looks, as highlights of the one table. */
  readonly hlIds: Map<string, number>;
}

/** DevHub's own marks on the terminal (`setMarks`). */
export interface Marks {
  readonly selection: readonly CopySpan[];
  readonly underline: readonly CopySpan[];
}

export function newTerminalView(fallback: {
  foreground: number;
  background: number;
}): TerminalView {
  return {
    state: initialGridState({ ...fallback, special: fallback.foreground }),
    cols: 0,
    rows: 0,
    cursor: undefined,
    modes: undefined,
    marks: undefined,
    linkIds: undefined,
    linkUris: new Map(),
    wrapped: new Set(),
    overrides: new Map(),
    selection: mixColors(fallback.foreground, fallback.background, 25),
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

/** The engine's frame into the grid. */
function applyFrame(
  view: TerminalView,
  frame: VtFrame,
  changes: GridChanges,
): void {
  for (const [styleId, style] of frame.styles)
    view.state.hl.set(
      hlId(view, `style:${String(styleId)}`),
      hlOf(style, view.state.defaults),
    );
  let grid = view.state.grids.get(GRID);
  if (
    grid === undefined ||
    grid.width !== frame.cols ||
    grid.height !== frame.rows
  ) {
    const size = frame.cols * frame.rows;
    grid = {
      id: GRID,
      width: frame.cols,
      height: frame.rows,
      chars: new Array<string>(size).fill(" "),
      hls: new Int32Array(size),
      dirty: new Set(),
    };
    view.state.grids.set(GRID, grid);
    for (let row = 0; row < frame.rows; row++) grid.dirty.add(row);
    changes.grids.add(GRID);
    view.linkIds = undefined;
    view.wrapped.clear();
    view.overrides.clear();
  }
  if (frame.links !== undefined)
    for (const [link, uri] of frame.links) view.linkUris.set(link, uri);
  const overrides = view.overrides;
  for (const row of frame.dirty) {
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
        styleId === 0 ? 0 : (view.hlIds.get(`style:${String(styleId)}`) ?? 0);
    }
    grid.dirty.add(row.y);
  }
}

/** Fold one message into the view; what the painter has to redraw. */
export function applyView(
  view: TerminalView,
  message: ControlToPage,
): GridChanges {
  const changes = emptyChanges();
  switch (message.kind) {
    case "layout":
      view.cols = message.cols;
      view.rows = message.rows;
      changes.layout = true;
      return changes;
    case "pane":
      if (message.frame.scrolled !== undefined)
        changes.scrolled.set(GRID, message.frame.scrolled);
      applyFrame(view, message.frame, changes);
      if (view.marks !== undefined) drawMarks(view);
      view.cursor = message.frame.cursor;
      view.modes = message.modes;
      changes.cursor = true;
      return changes;
    case "failure":
    case "clipboard":
    case "ended":
      return changes;
  }
}

/** The cells drawn over put back to their own look. */
function undraw(view: TerminalView): void {
  const grid = view.state.grids.get(GRID);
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
): number {
  const id = hlId(
    view,
    `over:${String(ground)}:${underline ? "u" : ""}:${String(hl)}`,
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
          ...(underline ? { underline: true } : {}),
        },
  );
  return id;
}

/**
 * DevHub's own selection and the hovered link's underline: drawn over the
 * cells in the selection colour, cell for cell. Empty spans take them away.
 */
export function setMarks(view: TerminalView, marks: Marks): GridChanges {
  const changes = emptyChanges();
  if (JSON.stringify(view.marks ?? null) === JSON.stringify(marks))
    return changes;
  view.marks =
    marks.selection.length === 0 && marks.underline.length === 0
      ? undefined
      : marks;
  drawMarks(view);
  changes.grids.add(GRID);
  return changes;
}

function drawMarks(view: TerminalView): void {
  const marks = view.marks;
  const grid = view.state.grids.get(GRID);
  undraw(view);
  if (marks === undefined || grid === undefined) return;
  const grounds = new Map<number, number>();
  const underlined = new Set<number>();
  const each = (spans: readonly CopySpan[], fn: (cell: number) => void) => {
    for (const { y, x0, x1 } of spans) {
      if (y < 0 || y >= grid.height) continue;
      for (let x = Math.max(0, x0); x <= x1 && x < grid.width; x++)
        fn(y * grid.width + x);
    }
  };
  each(marks.selection, (cell) => grounds.set(cell, view.selection));
  each(marks.underline, (cell) => underlined.add(cell));
  for (const cell of new Set([...grounds.keys(), ...underlined])) {
    const own = view.overrides.get(cell) ?? grid.hls[cell];
    view.overrides.set(cell, own);
    grid.hls[cell] = over(view, own, grounds.get(cell), underlined.has(cell));
    grid.dirty.add(Math.floor(cell / grid.width));
  }
}

/** Where the grid goes: the whole surface, from its first cell. */
export function terminalBoxes(view: TerminalView): GridBox[] {
  return view.state.grids.has(GRID)
    ? [
        {
          grid: GRID,
          row: 0,
          col: 0,
          width: view.cols,
          height: view.rows,
          z: CONTROL_Z.panes,
        },
      ]
    : [];
}
