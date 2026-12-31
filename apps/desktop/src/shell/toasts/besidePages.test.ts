import { describe, expect, it } from "vitest";
import { boxesOverlap } from "../../model/geometry";
import { besidePages, stackPlace } from "./besidePages";

describe("whether two boxes share area", () => {
  it("is true where they share area, never where they only touch", () => {
    const page = { x: 100, y: 100, width: 200, height: 100 };
    expect(
      boxesOverlap(page, { x: 250, y: 150, width: 100, height: 100 }),
    ).toBe(true);
    expect(boxesOverlap(page, { x: 300, y: 100, width: 50, height: 50 })).toBe(
      false,
    );
    expect(boxesOverlap(page, { x: 100, y: 0, width: 200, height: 100 })).toBe(
      false,
    );
  });
});

describe("the notices, which stand while the person works", () => {
  const stack = { x: 0, y: 60, width: 360, height: 120 };

  it("stay in their corner where no page is under them", () => {
    expect(besidePages(stack, [], 1200, 16)).toEqual({ kind: "corner" });
    expect(
      besidePages(
        stack,
        [{ x: 0, y: 400, width: 1200, height: 300 }],
        1200,
        16,
      ),
    ).toEqual({ kind: "corner" });
  });

  it("stand left of a page at the window's right, the gutter from it", () => {
    const page = { x: 700, y: 40, width: 500, height: 700 };
    const beside = besidePages(stack, [page], 1200, 16);
    expect(beside).toEqual({ kind: "beside", right: 1200 - 700 + 16 });
    const box = {
      ...stack,
      x: 1200 - (beside.kind === "beside" ? beside.right : 0) - stack.width,
    };
    expect(boxesOverlap(box, page)).toBe(false);
  });

  it("go past every page they meet", () => {
    const pages = [
      { x: 900, y: 40, width: 300, height: 700 },
      { x: 500, y: 40, width: 390, height: 700 },
    ];
    expect(besidePages(stack, pages, 1200, 16)).toEqual({
      kind: "beside",
      right: 1200 - 500 + 16,
    });
  });

  it("stand over the page where the window leaves no room beside it: a float then", () => {
    expect(
      besidePages(
        stack,
        [{ x: 200, y: 40, width: 1000, height: 700 }],
        1200,
        16,
      ),
    ).toEqual({ kind: "over" });
  });
});

describe("the notices and what they never cover", () => {
  const stack = { y: 60, width: 360, heights: [120], gap: 8, counted: 24 };
  const window = { width: 1200, height: 800 };
  const words = { x: 700, y: 90, width: 480, height: 50 };

  it("stand under the words, and at the top where they are not under the stack", () => {
    const top = { beside: { kind: "corner" }, down: 0, shown: 1 };
    expect(stackPlace(stack, [], [], window, 16)).toEqual(top);
    const aside = { ...words, x: 100 };
    expect(stackPlace(stack, [], [aside], window, 16)).toEqual(top);
    expect(stackPlace(stack, [], [words], window, 16)).toEqual({
      beside: { kind: "corner" },
      down: 90 + 50 + 16 - 60,
      shown: 1,
    });
  });

  it("stay beside the pages they meet lower down", () => {
    const page = { x: 700, y: 150, width: 500, height: 600 };
    expect(stackPlace(stack, [page], [words], window, 16)).toEqual({
      beside: { kind: "beside", right: 1200 - 700 + 16 },
      down: 0,
      shown: 1,
    });
  });

  it("stay at the top where the window has no room under the words", () => {
    const low = { width: 1200, height: 220 };
    expect(stackPlace(stack, [], [words], low, 16).down).toBe(0);
  });

  it("are as many as fit above where the person writes, with the line that counts the rest", () => {
    const three = { ...stack, heights: [150, 100, 120] };
    const small = { width: 650, height: 650 };
    const at = (y: number) =>
      stackPlace(
        three,
        [],
        [{ x: 0, y, width: 650, height: 650 - y }],
        small,
        16,
      );
    const all = 60 + 150 + 8 + 100 + 8 + 120;
    expect(at(all + 8)).toEqual({
      beside: { kind: "corner" },
      down: 0,
      shown: 3,
    });
    expect(at(all + 7).shown).toBe(2);
    const two = 60 + 100 + 8 + 120 + 8 + 24;
    expect(at(two + 8).shown).toBe(2);
    expect(at(two + 7).shown).toBe(1);
    // Not even one fits: it is still said.
    expect(at(80)).toEqual({ beside: { kind: "corner" }, down: 0, shown: 1 });
  });

  it("are fewer in a window too low for them all", () => {
    const three = { ...stack, heights: [150, 100, 120] };
    const low = { width: 1200, height: 400 };
    expect(stackPlace(three, [], [], low, 16).shown).toBe(2);
  });
});
