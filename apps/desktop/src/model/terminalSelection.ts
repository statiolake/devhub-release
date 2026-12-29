/**
 * A terminal selection's geometry and text, over any rows: the page's
 * (the screen it draws, `shell/terminal/control/selection.ts`) and the pty
 * host's (every row its engine keeps, history first, `PtyView`'s `copy`).
 * One reading for both, so what is drawn selected is what is copied,
 * however far the selection went past the screen.
 *
 * A selection's rows are the engine's (`VtFrame.top` is the screen's first):
 * they stay on their text whatever the view does.
 */

import type { Size } from "./geometry.js";
import { clamp } from "./clamp.js";

/** Cells of a row: columns `col0` to `col1` (end excluded). */
export interface CellSpan {
  readonly row: number;
  readonly col0: number;
  readonly col1: number;
}

/** A cell of the terminal, from its top left. */
export interface Cell {
  readonly x: number;
  readonly y: number;
}

/** From one cell to another in reading order, both inclusive: a wide character whole. */
export interface CellRange {
  readonly start: Cell;
  readonly end: Cell;
}

/** `cell`, or the nearest one of a grid that size. */
export function cellIn(cell: Cell, { width, height }: Size): Cell {
  return {
    x: Math.max(0, Math.min(width - 1, cell.x)),
    y: Math.max(0, Math.min(height - 1, cell.y)),
  };
}

/** What a gesture selects by: a drag's cells, a double-click's words, a triple-click's lines. */
export type Unit = "cell" | "word" | "line";

export interface Selection {
  /** Where it began: the end a shift-click or a drag does not move. */
  readonly anchor: Cell;
  /** Where the pointer is. */
  readonly head: Cell;
  readonly unit: Unit;
}

/** The rows a selection is over: the screen the page draws, or every row the engine keeps. */
export interface Rows {
  readonly width: number;
  readonly height: number;
  /** A cell's text: `""` the right half of a wide character. */
  cell(x: number, y: number): string;
  /** Row `y`'s text goes on in the next row (a soft wrap). */
  wrapped(y: number): boolean;
}

/**
 * What cell `x` of row `y` adds to its line's text. A wide character that did
 * not fit at the end of a row is on the next, and the blanks it left are the
 * terminal's, not the program's.
 */
export function textAt(rows: Rows, x: number, y: number): string {
  const text = rows.cell(x, y);
  if (
    text !== " " ||
    !rows.wrapped(y) ||
    y + 1 >= rows.height ||
    rows.width < 2 ||
    rows.cell(1, y + 1) !== ""
  )
    return text;
  for (let after = x + 1; after < rows.width; after++)
    if (rows.cell(after, y) !== " ") return text;
  return "";
}

/** Characters that end a word, besides blanks: Ghostty's `selection-word-chars`. */
const BOUNDARY = new Set([..."\t'\"│`|:;,()[]{}<>$"]);

/** Whether a cell's text shows nothing: a blank, a tab's, or the right half of a wide character. */
export function isBlankCell(text: string): boolean {
  return text === " " || text === "" || text === "\t";
}

type Kind = "blank" | "boundary" | "word";

function kindOf(text: string): Kind {
  if (isBlankCell(text)) return "blank";
  return BOUNDARY.has(text) ? "boundary" : "word";
}

/** Whether `a` comes before `b`, as text is read. */
export const before = (a: Cell, b: Cell) =>
  a.y < b.y || (a.y === b.y && a.x < b.x);

/** Whether `a` and `b` are one place. */
export const sameCell = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;

/** The cell a wide character's right half belongs to: its left half. */
function head(rows: Rows, at: Cell): Cell {
  return at.x > 0 &&
    rows.cell(at.x, at.y) === "" &&
    rows.cell(at.x - 1, at.y) !== ""
    ? { x: at.x - 1, y: at.y }
    : at;
}

/** The last cell of the character at `at`: a wide character's right half. */
export function lastCell(rows: Rows, at: Cell): Cell {
  return at.x + 1 < rows.width &&
    rows.cell(at.x, at.y) !== "" &&
    rows.cell(at.x + 1, at.y) === ""
    ? { x: at.x + 1, y: at.y }
    : at;
}

/** The cell after `at` in reading order across a soft wrap, if any. */
function next(rows: Rows, at: Cell): Cell | undefined {
  if (at.x + 1 < rows.width) return { x: at.x + 1, y: at.y };
  return at.y + 1 < rows.height && rows.wrapped(at.y)
    ? { x: 0, y: at.y + 1 }
    : undefined;
}

function previous(rows: Rows, at: Cell): Cell | undefined {
  if (at.x > 0) return { x: at.x - 1, y: at.y };
  return at.y > 0 && rows.wrapped(at.y - 1)
    ? { x: rows.width - 1, y: at.y - 1 }
    : undefined;
}

/**
 * The word at a cell, both ends inclusive: a run of word characters, of
 * blanks, or one boundary character (`(`, `|`, `:`…), as Ghostty takes
 * it. A wide character is one character of its run; a word goes on across
 * a soft wrap.
 */
export function wordAt(rows: Rows, at: Cell): CellRange {
  const start0 = head(rows, at);
  const kind = kindOf(rows.cell(start0.x, start0.y));
  if (kind === "boundary")
    return { start: start0, end: lastCell(rows, start0) };
  const same = (c: Cell) => {
    const { x, y } = head(rows, c);
    return kindOf(rows.cell(x, y)) === kind;
  };
  let start = start0;
  for (
    let p = previous(rows, start);
    p !== undefined && same(p);
    p = previous(rows, p)
  )
    start = p;
  let end = lastCell(rows, start0);
  for (let n = next(rows, end); n !== undefined && same(n); n = next(rows, n))
    end = n;
  return { start: head(rows, start), end: lastCell(rows, end) };
}

/** The first row of the line row `y` is in: a soft wrap goes on with the row above. */
export function lineTop(rows: Rows, y: number): number {
  let top = y;
  while (top > 0 && rows.wrapped(top - 1)) top--;
  return top;
}

/** The last row of the line row `y` is in. */
export function lineBottom(rows: Rows, y: number): number {
  let bottom = y;
  while (bottom + 1 < rows.height && rows.wrapped(bottom)) bottom++;
  return bottom;
}

/** The line at row `y`: its rows from the first to the last of a soft wrap. */
export function lineAt(rows: Rows, y: number): CellRange {
  return {
    start: { x: 0, y: lineTop(rows, y) },
    end: { x: rows.width - 1, y: lineBottom(rows, y) },
  };
}

/**
 * Where a selection starts and ends, both inclusive, in reading order: a
 * drag's cells (a wide character whole at either end), or the words or
 * lines its ends are in. An end beyond the rows is taken at their edge
 * (the first cell above them, the last below); undefined when the whole
 * selection is beyond them.
 */
export function selectionRange(
  selection: Selection,
  rows: Rows,
): CellRange | undefined {
  let a = selection.anchor;
  let b = selection.head;
  if (before(b, a)) [a, b] = [b, a];
  if (b.y < 0 || a.y >= rows.height || rows.width <= 0) return undefined;
  const x = (c: Cell) => clamp(c.x, 0, rows.width - 1);
  a = a.y < 0 ? { x: 0, y: 0 } : { x: x(a), y: a.y };
  b =
    b.y >= rows.height
      ? { x: rows.width - 1, y: rows.height - 1 }
      : { x: x(b), y: b.y };
  switch (selection.unit) {
    case "cell":
      return { start: head(rows, a), end: lastCell(rows, b) };
    case "word":
      return { start: wordAt(rows, a).start, end: wordAt(rows, b).end };
    case "line":
      return { start: lineAt(rows, a.y).start, end: lineAt(rows, b.y).end };
  }
}

/** A range's cells row by row. */
export function* rowsOfRange(
  range: CellRange,
  width: number,
): Generator<CellSpan> {
  const { start, end } = range;
  for (let row = start.y; row <= end.y; row++)
    yield {
      row,
      col0: row === start.y ? start.x : 0,
      col1: row === end.y ? end.x + 1 : width,
    };
}

/**
 * The selection's text, as a terminal copies it: each wide character once,
 * a soft-wrapped row joined to the next, every line with its trailing
 * blanks dropped.
 */
export function selectedText(selection: Selection, rows: Rows): string {
  const range = selectionRange(selection, rows);
  if (range === undefined) return "";
  let text = "";
  /** The line so far: the rows a wrap joined. */
  let line = "";
  for (const { row: y, col0, col1 } of rowsOfRange(range, rows.width)) {
    for (let x = col0; x < col1; x++) line += textAt(rows, x, y);
    if (y < range.end.y && rows.wrapped(y)) continue;
    text += line.replace(/[ \t]+$/, "");
    if (y < range.end.y) text += "\n";
    line = "";
  }
  return text;
}
