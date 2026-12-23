import { describe, expect, it } from "vitest";
import { foundOnRows } from "./terminalFind.js";
import type { Rows } from "./terminalSelection.js";

const ANY = { caseSensitive: false, word: false };

/** Rows of `width` cells; one that ends in `↵` goes on in the next, a wide character takes two. */
function rows(width: number, ...lines: string[]): Rows {
  const cells = lines.map((line) => {
    const row = [...line.replace("↵", "")].flatMap((one) =>
      /[぀-鿿]/u.test(one) ? [one, ""] : [one],
    );
    while (row.length < width) row.push(" ");
    return row;
  });
  return {
    width,
    height: lines.length,
    cell: (x, y) => cells[y]?.[x] ?? " ",
    wrapped: (y) => lines[y]?.endsWith("↵") ?? false,
  };
}

describe("a query on a terminal's rows", () => {
  it("is found by the cells it is drawn on, wide characters whole", () => {
    expect(foundOnRows(rows(10, "a 日本語 b"), "本語", ANY)).toEqual([
      { start: { x: 4, y: 0 }, end: { x: 7, y: 0 } },
    ]);
  });

  it("is found across a line's wrap, and never from one line into the next", () => {
    expect(foundOnRows(rows(4, "say↵", "Word"), "yw", ANY)).toEqual([]);
    expect(foundOnRows(rows(4, "sayw↵", "ord"), "Word", ANY)).toEqual([
      { start: { x: 3, y: 0 }, end: { x: 2, y: 1 } },
    ]);
    expect(foundOnRows(rows(4, "sayw", "ord"), "word", ANY)).toEqual([]);
  });

  it("is found across a wrap a wide character did not fit before", () => {
    expect(foundOnRows(rows(4, "say↵", "日本"), "y日", ANY)).toEqual([
      { start: { x: 2, y: 0 }, end: { x: 1, y: 1 } },
    ]);
  });

  it("is found by case and as a whole word when asked", () => {
    const on = rows(20, "Make makefile make");
    const at = (options: Partial<typeof ANY>) =>
      foundOnRows(on, "make", { ...ANY, ...options }).map(
        ({ start }) => start.x,
      );
    expect(at({})).toEqual([0, 5, 14]);
    expect(at({ caseSensitive: true })).toEqual([5, 14]);
    expect(at({ word: true })).toEqual([0, 14]);
  });

  it("does not find the blank cells after a line's text", () => {
    expect(foundOnRows(rows(6, "a b"), " ", ANY)).toHaveLength(1);
  });
});
