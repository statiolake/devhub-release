import { describe, expect, it } from "vitest";
import { ICON_FAMILY, PART_Z, fontOf, iconBox, mixColors } from "./painter";

describe("a colour mixed into another", () => {
  it("goes that share of the way", () => {
    expect(mixColors(0xffffff, 0x000000, 0)).toBe(0xffffff);
    expect(mixColors(0xffffff, 0x000000, 100)).toBe(0x000000);
    expect(mixColors(0xff0000, 0x0000ff, 50)).toBe(0x800080);
  });
});

describe("a level's parts", () => {
  it("stack by declared order: a pane's ground, a picture over it, the grid", () => {
    const order = Object.entries(PART_Z)
      .sort(([, a], [, b]) => a - b)
      .map(([part]) => part);
    expect(order).toEqual(["pane", "shadow", "grid"]);
  });

  it("are never ordered by their place in the page", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("./painter.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(/\.prepend\(|lastElementChild/);
  });
});

describe("an icon's design box", () => {
  const m = (width: number) => ({
    width,
    actualBoundingBoxLeft: -2,
    actualBoundingBoxRight: 6,
    actualBoundingBoxAscent: 5,
    actualBoundingBoxDescent: 1,
  });

  it("is the em square for Symbols Nerd Font Mono (advance one em)", () => {
    const box = iconBox(m(12), 12);
    expect([box.left, box.right]).toEqual([0, 12]);
    expect(box.ascent).toBeCloseTo(9.6);
    expect(box.descent).toBeCloseTo(2.4);
  });

  it("is the ink for another font's glyph", () => {
    expect(iconBox(m(7), 12)).toEqual({
      left: -2,
      right: 6,
      ascent: 5,
      descent: 1,
    });
  });
});

describe("Nerd Font icons in every pane", () => {
  it("lead every font stack of the grid, whatever the terminal font is", () => {
    for (const family of ["", "Menlo", '"JetBrains Mono"']) {
      expect(fontOf({ size: 13, family } as never)).toContain(
        `13px ${ICON_FAMILY}, `,
      );
    }
    expect(
      fontOf({ size: 13, family: "Menlo" } as never, { bold: true } as never),
    ).toContain(`bold 13px ${ICON_FAMILY}`);
  });

  it("are bundled and declared for the icon code points only", async () => {
    const { readFile, access } = await import("node:fs/promises");
    const css = await readFile(new URL("./grid.css", import.meta.url), "utf8");
    expect(css).toContain(`font-family: "DevHub Nerd Symbols"`);
    expect(css).toMatch(/unicode-range:[^;]*U\+E000-F8FF/);
    await access(
      new URL("./fonts/SymbolsNerdFontMono-Regular.ttf", import.meta.url),
    );
  });
});
