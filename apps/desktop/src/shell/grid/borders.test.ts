import { describe, expect, it } from "vitest";
import { rowBleed } from "./borders";

describe("a row's grounds past its cells", () => {
  const cell = { width: 10, height: 20 };
  it("go on from its edge cells sideways", () => {
    expect(rowBleed(3, 4, 1, cell, { l: 5, r: 4, t: 0, b: 0 })).toEqual([
      { col: 0, x: -5, y: 20, w: 5, h: 20 },
      { col: 2, x: 30, y: 20, w: 4, h: 20 },
    ]);
  });

  it("go on up from the first row and down from the last, cell by cell", () => {
    expect(rowBleed(2, 1, 0, cell, { l: 5, r: 0, t: 8, b: 6 })).toEqual([
      { col: 0, x: -5, y: 0, w: 5, h: 20 },
      { col: 0, x: -5, y: -8, w: 5, h: 8 },
      { col: 0, x: 0, y: -8, w: 10, h: 8 },
      { col: 1, x: 10, y: -8, w: 10, h: 8 },
      { col: 0, x: -5, y: 20, w: 5, h: 6 },
      { col: 0, x: 0, y: 20, w: 10, h: 6 },
      { col: 1, x: 10, y: 20, w: 10, h: 6 },
    ]);
  });

  it("are nothing without a bleed", () => {
    expect(rowBleed(3, 4, 0, cell, { l: 0, r: 0, t: 0, b: 0 })).toEqual([]);
  });
});
