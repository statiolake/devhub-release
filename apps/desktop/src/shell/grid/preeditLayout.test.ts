import { describe, expect, it } from "vitest";
import { charCells } from "../../model/terminalCells";
import { preeditLayout } from "./preeditLayout";

describe("the preedit, cell by cell", () => {
  it("takes the cells the grid gives each character", () => {
    expect(charCells("a")).toBe(1);
    expect(charCells("に")).toBe(2);
    expect(charCells("漢")).toBe(2);
    expect(charCells("ｱ")).toBe(1); // halfwidth katakana
    expect(charCells("Ａ")).toBe(2); // fullwidth
    expect([charCells("✅"), charCells("🚀"), charCells("©")]).toEqual([
      2, 2, 1,
    ]);
    expect(charCells("゙")).toBe(0); // a combining voiced mark
    expect(preeditLayout("aにほ")).toEqual({
      chars: [
        { ch: "a", col: 0, cells: 1 },
        { ch: "に", col: 1, cells: 2 },
        { ch: "ほ", col: 3, cells: 2 },
      ],
      cells: 5,
    });
    // A combining mark joins the character before it.
    expect(preeditLayout("がき").chars).toEqual([
      { ch: "が", col: 0, cells: 2 },
      { ch: "き", col: 2, cells: 2 },
    ]);
  });
});
