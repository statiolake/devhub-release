import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { inkSpan } from "./cursorInk";

/** A grid of `rows` rows of cells (a wide character's second cell is ""). */
function gridOf(rows: readonly string[][]) {
  return {
    width: rows[0]?.length ?? 0,
    height: rows.length,
    chars: rows.flat(),
  };
}

describe("the cursor's ink: which cells", () => {
  const grid = gridOf([[..."0123456789"], [..."abcdefghij"]]);

  it("is the cell under the cursor, and a column each side", () => {
    expect(inkSpan(grid, 4, 1)).toEqual({ row: 1, col0: 3, col1: 6 });
  });

  it("is clamped to the grid, and nothing off it", () => {
    expect(inkSpan(grid, 0, 0)).toEqual({ row: 0, col0: 0, col1: 2 });
    expect(inkSpan(grid, 9, 0)).toEqual({ row: 0, col0: 8, col1: 10 });
    expect(inkSpan(grid, 0, 2)).toBeUndefined();
    expect(inkSpan(grid, 10, 0)).toBeUndefined();
  });

  it("takes a wide character whole, under the cursor and on either edge", () => {
    const wide = gridOf([["a", "b", "日", "", "c", "本", "", "d"]]);
    expect(inkSpan(wide, 2, 0)).toEqual({ row: 0, col0: 1, col1: 5 });
    // On `c`, one column more each side lands on the second cell of 日 and
    // the first of 本: both are taken whole.
    expect(inkSpan(wide, 4, 0)).toEqual({ row: 0, col0: 2, col1: 7 });
  });
});

describe("nothing of the text is drawn in the cursor itself", () => {
  const read = (path: string) =>
    readFile(new URL(path, import.meta.url), "utf8");

  it("the terminal's cursor holds only its ink", async () => {
    const elements = await read("../terminal/control/elements.ts");
    const display = await read("../terminal/control/display.ts");
    const appends = [...elements.matchAll(/\bcursor\.append\(([^)]*)\)/g)];
    expect(appends.map((m) => m[1])).toEqual(["ink"]);
    expect(display).not.toMatch(/\bcursor\.append|paintCursorCell/);
  });
});
