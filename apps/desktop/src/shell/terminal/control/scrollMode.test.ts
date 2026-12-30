import { describe, expect, it } from "vitest";
import { readKey } from "../../../model/vimKeys";
import { US_ONLY } from "../../surfaces/baseKeys";
import { selectedText, type Rows } from "./selection";
import {
  SCROLL_TO_END,
  scrollModeKey,
  scrollModeSelection,
  startScrollMode,
  TERMINAL_MODE_NAMES,
  terminalMode,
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
    const step = scrollModeKey(now, key, ROWS);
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

  it("reads its Control keys on a layout with no Latin letters", () => {
    const read = readKey(
      {
        key: "в",
        code: "KeyD",
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
        metaKey: false,
      },
      false,
      US_ONLY,
    );
    if (read.kind !== "key") throw new Error(read.kind);
    const mode = startScrollMode({ x: 0, y: 0 }, ROWS);
    expect(scrollModeKey(mode, read.key, ROWS)).toEqual(
      scrollModeKey(mode, "<C-d>", ROWS),
    );
  });

  it("takes Shift from a key with a name, not from a Control chord", () => {
    const mode = press(startScrollMode({ x: 0, y: 0 }, ROWS), "l", "v");
    expect(press(mode, "<S-Right>").cursor).toEqual({ x: 2, y: 0 });
    // Ctrl+Shift+C, a terminal's Copy on Linux, is not Ctrl+C: the mode stays.
    expect(press(mode, "<C-S-c>")).toEqual(mode);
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
    expect(scrollModeKey(top, "k", ROWS)).toEqual({
      mode: top,
      scroll: -1,
    });
    const bottom = startScrollMode({ x: 3, y: 3 }, ROWS);
    expect(scrollModeKey(bottom, "j", ROWS)).toEqual({
      mode: bottom,
      scroll: 1,
    });
    expect(scrollModeKey(top, "<C-u>", ROWS).scroll).toBe(-2);
    expect(scrollModeKey(top, "<C-f>", ROWS).scroll).toBe(4);
    expect(scrollModeKey(bottom, "g", ROWS)).toEqual({
      mode: { cursor: { x: 0, y: 0 }, unit: "cell" },
      scroll: -SCROLL_TO_END,
    });
  });

  it("v begins a selection the cursor extends; y copies it and leaves at the end of the history", () => {
    const mode = press(startScrollMode({ x: 0, y: 0 }, ROWS), "v", "$", "j");
    expect(selectedText(scrollModeSelection(mode), ROWS)).toBe(
      "one two\n  three",
    );
    expect(scrollModeKey(mode, "y", ROWS)).toEqual({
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
    expect(scrollModeKey(none, "y", ROWS)).toEqual({
      mode: none,
    });
  });

  it("Escape puts a selection away, then leaves; q leaves at once", () => {
    const selecting = press(startScrollMode({ x: 0, y: 0 }, ROWS), "v", "l");
    const away = scrollModeKey(selecting, "<Esc>", ROWS);
    expect(away).toEqual({ mode: { cursor: { x: 1, y: 0 }, unit: "cell" } });
    expect(scrollModeKey(away.mode!, "<Esc>", ROWS)).toEqual({
      scroll: SCROLL_TO_END,
    });
    expect(scrollModeKey(selecting, "q", ROWS)).toEqual({
      scroll: SCROLL_TO_END,
    });
  });

  it("keeps the cursor on screen; the selection's beginning stays on its text in the engine's rows, however far the view goes", () => {
    // The screen's first row is the engine's row 10.
    const step = scrollModeKey(
      startScrollMode({ x: 1, y: 1 }, ROWS),
      "v",
      ROWS,
      10,
    );
    const mode = step.mode!;
    expect(mode.anchor).toEqual({ x: 1, y: 11 });
    // `k` past the top scrolls the view; the anchor is where it was.
    const up = scrollModeKey(
      { ...mode, cursor: { x: 1, y: 0 } },
      "k",
      ROWS,
      10,
    );
    expect(up.scroll).toBe(-1);
    expect(up.mode!.anchor).toEqual({ x: 1, y: 11 });
    // Ten rows up the history (the screen's first row the engine's 0): the
    // selection runs from the cursor to the anchor below the screen.
    expect(scrollModeSelection(up.mode!, 0)).toEqual({
      anchor: { x: 1, y: 11 },
      head: { x: 1, y: 0 },
      unit: "cell",
    });
  });

  it("a key that means nothing in the mode changes nothing, and is not the program's", () => {
    const mode = startScrollMode({ x: 0, y: 0 }, ROWS);
    expect(scrollModeKey(mode, "x", ROWS)).toEqual({
      mode,
    });
  });

  it("opens the find bar with / and ?, the mode staying", () => {
    const rows = {
      width: 4,
      height: 2,
      cell: () => " ",
      wrapped: () => false,
    };
    const mode = startScrollMode(undefined, rows);
    const acts = ["/", "?"].map((key) => scrollModeKey(mode, key, rows));
    expect(acts).toEqual([
      { mode, find: true },
      { mode, find: true },
    ]);
  });
});

describe("what the surface is told of it", () => {
  it("is where the keys go, and what the selection begun takes", () => {
    const cursor = { x: 0, y: 0 };
    expect(terminalMode(undefined)).toBe("program");
    expect(terminalMode({ cursor, unit: "cell" })).toBe("scrollback");
    expect(terminalMode({ cursor, anchor: cursor, unit: "cell" })).toBe(
      "visual",
    );
    expect(terminalMode({ cursor, anchor: cursor, unit: "line" })).toBe(
      "visualLine",
    );
    expect(TERMINAL_MODE_NAMES.visualLine).toBe(
      "スクロールバック · ビジュアル 行",
    );
  });
});
