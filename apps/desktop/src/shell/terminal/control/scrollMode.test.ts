import { describe, expect, it } from "vitest";
import { selectedText, type Rows } from "./selection";
import {
  SCROLL_TO_END,
  scrollModeKey,
  scrollModeScrolled,
  scrollModeSelection,
  startScrollMode,
  type ScrollMode,
} from "./scrollMode";

function rowsOf(lines: readonly string[], width = 12): Rows {
  return {
    width,
    height: lines.length,
    cell: (x, y) => lines[y]?.[x] ?? " ",
    wrapped: () => false,
  };
}

const ROWS = rowsOf(["one two", "  three", "", "$ ls -la"]);
const press = (mode: ScrollMode, ...keys: string[]) =>
  keys.reduce((now, key) => {
    const step = scrollModeKey(now, { key, ctrl: false }, ROWS);
    if (step.mode === undefined) throw new Error(`${key} left the mode`);
    return step.mode;
  }, mode);

describe("a terminal's scrollback mode", () => {
  it("starts at the terminal's cursor, drawn as one cell", () => {
    const mode = startScrollMode({ x: 2, y: 3 }, ROWS);
    expect(scrollModeSelection(mode)).toEqual({
      anchor: { x: 2, y: 3 },
      head: { x: 2, y: 3 },
      unit: "cell",
    });
    expect(startScrollMode(undefined, ROWS).cursor).toEqual({ x: 0, y: 3 });
  });

  it("moves by cells, words and line ends, staying in the view", () => {
    const mode = startScrollMode({ x: 0, y: 0 }, ROWS);
    expect(press(mode, "l", "l").cursor).toEqual({ x: 2, y: 0 });
    expect(press(mode, "h").cursor).toEqual({ x: 0, y: 0 });
    expect(press(mode, "w").cursor).toEqual({ x: 4, y: 0 });
    expect(press(mode, "w", "w").cursor).toEqual({ x: 2, y: 1 });
    expect(press(mode, "$").cursor).toEqual({ x: 6, y: 0 });
    expect(press(mode, "$", "b").cursor).toEqual({ x: 4, y: 0 });
    expect(press(mode, "j", "^").cursor).toEqual({ x: 2, y: 1 });
    expect(press(mode, "L").cursor).toEqual({ x: 0, y: 3 });
  });

  it("scrolls the history when the cursor passes an edge, by half pages and pages, and to either end", () => {
    const top = startScrollMode({ x: 3, y: 0 }, ROWS);
    expect(scrollModeKey(top, { key: "k", ctrl: false }, ROWS)).toEqual({
      mode: top,
      scroll: -1,
    });
    const bottom = startScrollMode({ x: 3, y: 3 }, ROWS);
    expect(scrollModeKey(bottom, { key: "j", ctrl: false }, ROWS)).toEqual({
      mode: bottom,
      scroll: 1,
    });
    expect(scrollModeKey(top, { key: "u", ctrl: true }, ROWS).scroll).toBe(-2);
    expect(scrollModeKey(top, { key: "f", ctrl: true }, ROWS).scroll).toBe(4);
    expect(scrollModeKey(bottom, { key: "g", ctrl: false }, ROWS)).toEqual({
      mode: { cursor: { x: 0, y: 0 }, unit: "cell" },
      scroll: -SCROLL_TO_END,
    });
  });

  it("v begins a selection the cursor extends; y copies it and leaves at the end of the history", () => {
    const mode = press(startScrollMode({ x: 0, y: 0 }, ROWS), "v", "$", "j");
    expect(selectedText(scrollModeSelection(mode), ROWS)).toBe(
      "one two\n  three",
    );
    expect(scrollModeKey(mode, { key: "y", ctrl: false }, ROWS)).toEqual({
      copy: true,
      scroll: SCROLL_TO_END,
    });
    // V: whole lines, wherever the cursor is in them.
    const lines = press(startScrollMode({ x: 5, y: 1 }, ROWS), "V", "k");
    expect(selectedText(scrollModeSelection(lines), ROWS)).toBe(
      "one two\n  three",
    );
    // With no selection, y copies nothing and stays.
    const none = startScrollMode({ x: 0, y: 0 }, ROWS);
    expect(scrollModeKey(none, { key: "y", ctrl: false }, ROWS)).toEqual({
      mode: none,
    });
  });

  it("Escape puts a selection away, then leaves; q leaves at once", () => {
    const selecting = press(startScrollMode({ x: 0, y: 0 }, ROWS), "v", "l");
    const away = scrollModeKey(selecting, { key: "Escape", ctrl: false }, ROWS);
    expect(away).toEqual({ mode: { cursor: { x: 1, y: 0 }, unit: "cell" } });
    expect(
      scrollModeKey(away.mode!, { key: "Escape", ctrl: false }, ROWS),
    ).toEqual({ scroll: SCROLL_TO_END });
    expect(scrollModeKey(selecting, { key: "q", ctrl: false }, ROWS)).toEqual({
      scroll: SCROLL_TO_END,
    });
  });

  it("keeps the cursor on screen when the view scrolls; the selection's beginning goes with its text to the view's edge", () => {
    const mode = press(startScrollMode({ x: 1, y: 1 }, ROWS), "v", "j");
    expect(scrollModeScrolled(mode, 1, ROWS)).toEqual({
      cursor: { x: 1, y: 2 },
      anchor: { x: 1, y: 0 },
      unit: "cell",
    });
    expect(scrollModeScrolled(mode, -9, ROWS).anchor).toEqual({ x: 1, y: 3 });
  });

  it("a key that means nothing in the mode changes nothing, and is not the program's", () => {
    const mode = startScrollMode({ x: 0, y: 0 }, ROWS);
    expect(scrollModeKey(mode, { key: "x", ctrl: false }, ROWS)).toEqual({
      mode,
    });
  });
});
