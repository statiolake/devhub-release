import { describe, expect, it } from "vitest";
import { besidePages, overlaps } from "./besidePages";

describe("whether two boxes share area", () => {
  it("is true where they share area, never where they only touch", () => {
    const page = { x: 100, y: 100, width: 200, height: 100 };
    expect(overlaps(page, { x: 250, y: 150, width: 100, height: 100 })).toBe(
      true,
    );
    expect(overlaps(page, { x: 300, y: 100, width: 50, height: 50 })).toBe(
      false,
    );
    expect(overlaps(page, { x: 100, y: 0, width: 200, height: 100 })).toBe(
      false,
    );
  });
});

describe("the notices, which stand while the person works", () => {
  const stack = { x: 0, y: 60, width: 360, height: 120 };

  it("stay in their corner where no page is under them", () => {
    expect(besidePages(stack, [], 1200, 16)).toBeUndefined();
    expect(
      besidePages(
        stack,
        [{ x: 0, y: 400, width: 1200, height: 300 }],
        1200,
        16,
      ),
    ).toBeUndefined();
  });

  it("stand left of a page at the window's right, the gutter from it", () => {
    const page = { x: 700, y: 40, width: 500, height: 700 };
    const right = besidePages(stack, [page], 1200, 16);
    expect(right).toBe(1200 - 700 + 16);
    const box = {
      ...stack,
      x: 1200 - (typeof right === "number" ? right : 0) - stack.width,
    };
    expect(overlaps(box, page)).toBe(false);
  });

  it("go past every page they meet", () => {
    const pages = [
      { x: 900, y: 40, width: 300, height: 700 },
      { x: 500, y: 40, width: 390, height: 700 },
    ];
    expect(besidePages(stack, pages, 1200, 16)).toBe(1200 - 500 + 16);
  });

  it("stand over the page where the window leaves no room beside it: a float then", () => {
    expect(
      besidePages(
        stack,
        [{ x: 200, y: 40, width: 1000, height: 700 }],
        1200,
        16,
      ),
    ).toBe("over");
  });
});
