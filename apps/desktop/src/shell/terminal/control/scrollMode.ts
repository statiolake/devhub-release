/**
 * A terminal's scrollback mode (`docs/keybindings.md`, `terminal_scroll_mode`).
 *
 * Pure: the surface's marks (`marks.ts`) hold the mode, draw its cursor and
 * selection as DevHub's selection (`selection.ts`), scroll the view's history
 * and copy.
 */

import { MODE_NAMES } from "../../../editor/core/modeNames";
import {
  isBlankCell,
  cellIn,
  cellBelow,
} from "../../../model/terminalSelection";
import { halfPage } from "../../../model/halfPage";
import { keyParts, withoutModifier, type Key } from "../../../model/vimKeys";
import { wordAt, type Cell, type Rows, type Selection } from "./selection";

export interface ScrollMode {
  /** Where the cursor is, on the screen. */
  readonly cursor: Cell;
  /**
   * Where the selection began, once `v` or `V` began one: in the engine's
   * rows (the screen's row plus `top`), not the screen's.
   */
  readonly anchor?: Cell;
  readonly unit: "cell" | "line";
}

/**
 * Where a terminal's keys go, as its surface tells it: to the program, or
 * through its history, with a selection begun by characters or by lines.
 */
export type TerminalMode = "program" | "scrollback" | "visual" | "visualLine";

/** The terminal's mode, from its scrollback mode while it is in one. */
export function terminalMode(mode: ScrollMode | undefined): TerminalMode {
  if (mode === undefined) return "program";
  if (mode.anchor === undefined) return "scrollback";
  return mode.unit === "line" ? "visualLine" : "visual";
}

/** What each is called, in the status bar. */
export const TERMINAL_MODE_NAMES: Readonly<Record<TerminalMode, string>> = {
  program: MODE_NAMES.normal,
  scrollback: "スクロールバック",
  visual: `スクロールバック · ${MODE_NAMES.visual}`,
  visualLine: `スクロールバック · ${MODE_NAMES.visualLine}`,
};

export interface ScrollStep {
  /** The mode after the key; absent: the mode is left. */
  readonly mode?: ScrollMode;
  /** Lines to move the view through the history: up negative. */
  readonly scroll?: number;
  /** `/` and `?` open the find bar. */
  readonly find?: true;
  /** Copy the selection (before leaving). */
  readonly copy?: true;
}

/** Further than any history: the view stops at its end. */
export const SCROLL_TO_END = 1_000_000;

/** The mode as it starts: the cursor where the terminal's is, else at the bottom left. */
export function startScrollMode(
  cursor: Cell | undefined,
  rows: Rows,
): ScrollMode {
  return {
    cursor: cellIn(cursor ?? { x: 0, y: rows.height - 1 }, rows),
    unit: "cell",
  };
}

/**
 * What the surface draws and copies for the mode, in the engine's rows: the
 * cursor's cell, or the selection to it. `top`: the screen's first row.
 */
export function scrollModeSelection(mode: ScrollMode, top = 0): Selection {
  const head = cellBelow(mode.cursor, top);
  return {
    anchor: mode.anchor ?? head,
    head,
    unit: mode.anchor === undefined ? "cell" : mode.unit,
  };
}

/** The last cell of row `y` that is not blank (its first when it is empty). */
function lineEnd(rows: Rows, y: number): number {
  for (let x = rows.width - 1; x > 0; x--) {
    const text = rows.cell(x, y);
    if (!isBlankCell(text)) return x;
  }
  return 0;
}

/** The first cell of row `y` that is not blank. */
function firstInk(rows: Rows, y: number): number {
  for (let x = 0; x < rows.width; x++) {
    const text = rows.cell(x, y);
    if (!isBlankCell(text)) return x;
  }
  return 0;
}

/**
 * One key in the mode; Shift with a key that has a name is that key. A key
 * that means nothing here changes nothing.
 * `top`: the screen's first row in the engine's, where `v` and `V` begin.
 */
export function scrollModeKey(
  mode: ScrollMode,
  pressed: Key,
  rows: Rows,
  top = 0,
): ScrollStep {
  const last = rows.height - 1;
  const at = (cursor: Cell, scroll?: number): ScrollStep => ({
    mode: { ...mode, cursor: cellIn(cursor, rows) },
    ...(scroll === undefined || scroll === 0 ? {} : { scroll }),
  });
  /** Up or down by `n` rows: past the view's edge the history moves instead. */
  const vertical = (n: number): ScrollStep => {
    const y = mode.cursor.y + n;
    const over = y < 0 ? y : y > last ? y - last : 0;
    return at({ x: mode.cursor.x, y }, over);
  };
  const page = (n: number): ScrollStep => ({ mode, scroll: n });
  const { x, y } = mode.cursor;
  const key =
    keyParts(pressed).name === undefined
      ? pressed
      : withoutModifier(pressed, "S");
  const selectsNothing: ScrollStep = {
    mode: { cursor: mode.cursor, unit: "cell" },
  };
  switch (key) {
    case "<C-u>":
      return page(-halfPage(rows.height));
    case "<C-d>":
      return page(halfPage(rows.height));
    case "<C-b>":
      return page(-rows.height);
    case "<C-f>":
      return page(rows.height);
    case "<C-y>":
      return page(-1);
    case "<C-e>":
      return page(1);
    case "<C-c>":
      return { scroll: SCROLL_TO_END };
    case "h":
    case "<Left>":
      return at({ x: x - 1, y });
    case "l":
    case "<Right>":
      return at({ x: x + 1, y });
    case "k":
    case "<Up>":
      return vertical(-1);
    case "j":
    case "<Down>":
      return vertical(1);
    case "<PageUp>":
      return page(-rows.height);
    case "<PageDown>":
      return page(rows.height);
    case "0":
    case "<Home>":
      return at({ x: 0, y });
    case "^":
      return at({ x: firstInk(rows, y), y });
    case "$":
    case "<End>":
      return at({ x: lineEnd(rows, y), y });
    case "w": {
      // The start of the next word: past this one, then past what is between.
      let next = wordAt(rows, mode.cursor).end.x + 1;
      while (next < rows.width && isBlankCell(rows.cell(next, y))) next++;
      return next < rows.width
        ? at({ x: next, y })
        : y < last
          ? at({ x: firstInk(rows, y + 1), y: y + 1 })
          : { mode };
    }
    case "b": {
      // Inside a word: its start. At its start already: the word before.
      const start = wordAt(rows, mode.cursor).start.x;
      if (start < x && !isBlankCell(rows.cell(x, y)))
        return at({ x: start, y });
      let before = start - 1;
      while (before >= 0 && isBlankCell(rows.cell(before, y))) before--;
      return before >= 0
        ? at({ x: wordAt(rows, { x: before, y }).start.x, y })
        : y > 0
          ? at({ x: lineEnd(rows, y - 1), y: y - 1 })
          : { mode };
    }
    case "e":
      return at({
        x: wordAt(rows, { x: Math.min(rows.width - 1, x + 1), y }).end.x,
        y,
      });
    case "H":
      return at({ x, y: 0 });
    case "M":
      return at({ x, y: Math.floor(last / 2) });
    case "L":
      return at({ x, y: last });
    case "g":
      return at({ x: 0, y: 0 }, -SCROLL_TO_END);
    case "G":
      return at({ x: 0, y: last }, SCROLL_TO_END);
    case "v":
    case "V": {
      const unit = key === "v" ? "cell" : "line";
      // The same key again puts the selection away; the other changes its unit.
      if (mode.anchor !== undefined && mode.unit === unit)
        return selectsNothing;
      const anchor = mode.anchor ?? cellBelow(mode.cursor, top);
      return { mode: { ...mode, anchor, unit } };
    }
    case "/":
    case "?":
      return { mode, find: true };
    case "y":
    case "<CR>":
      return mode.anchor === undefined
        ? { mode }
        : { copy: true, scroll: SCROLL_TO_END };
    case "<Esc>":
      // A selection is put away first; with none, the mode is left.
      return mode.anchor === undefined
        ? { scroll: SCROLL_TO_END }
        : selectsNothing;
    case "q":
    case "i":
      return { scroll: SCROLL_TO_END };
    default:
      return { mode };
  }
}
