// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mouseToPlaces } from "./mouse";

const lines = (...text: string[]) => ({
  getLineCount: () => text.length,
  getLineContent: (n: number) => text[n - 1],
});

/** Monaco's ISelection: from (selection start) to (position). */
const sel = (sl: number, sc: number, pl: number, pc: number) => ({
  selectionStartLineNumber: sl,
  selectionStartColumn: sc,
  positionLineNumber: pl,
  positionColumn: pc,
});

const place = (hl: number, hc: number, al = hl, ac = hc) => ({
  head: { lineNumber: hl, column: hc },
  anchor: { lineNumber: al, column: ac },
});

describe("the mouse's selections as the engine's places", () => {
  it("a click is a caret", () => {
    expect(mouseToPlaces(lines("abc"), [sel(1, 2, 1, 2)])).toEqual({
      cursors: [place(1, 2)],
      primary: 0,
    });
  });

  it("a drag forward ends on the grapheme before Monaco's end", () => {
    expect(mouseToPlaces(lines("a😀cd"), [sel(1, 1, 1, 4)])).toEqual({
      cursors: [place(1, 2, 1, 1)],
      primary: 0,
    });
  });

  it("a drag backward keeps its head and moves the anchor back", () => {
    expect(mouseToPlaces(lines("abcdef"), [sel(1, 5, 1, 2)])).toEqual({
      cursors: [place(1, 2, 1, 4)],
      primary: 0,
    });
  });

  it("a drag to column 1 of a line ends past the line above's end", () => {
    expect(mouseToPlaces(lines("ab", "cd"), [sel(1, 1, 2, 1)])).toEqual({
      cursors: [place(1, 3, 1, 1)],
      primary: 0,
    });
  });

  it("a one-grapheme drag is a caret", () => {
    expect(mouseToPlaces(lines("abc"), [sel(1, 1, 1, 2)])).toEqual({
      cursors: [place(1, 1)],
      primary: 0,
    });
  });

  it("Alt+click: the primary (Monaco's first) is kept among sorted cursors", () => {
    expect(
      mouseToPlaces(lines("abc", "def", "ghi"), [
        sel(3, 2, 3, 2),
        sel(1, 1, 1, 1),
        sel(2, 3, 2, 3),
      ]),
    ).toEqual({ cursors: [place(1, 1), place(2, 3), place(3, 2)], primary: 2 });
  });

  it("two drags whose heads meet after the move are one cursor", () => {
    expect(
      mouseToPlaces(lines("abcdef"), [sel(1, 1, 1, 4), sel(1, 3, 1, 3)]),
    ).toEqual({ cursors: [place(1, 3, 1, 1)], primary: 0 });
  });
});
