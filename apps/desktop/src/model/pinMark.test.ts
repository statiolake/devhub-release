/**
 * A pin's mark and its overlay's box (`pinMark.ts`): the numbers are the
 * design language's, and the box holds the whole mark, cut to the page.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MARK_HEIGHT,
  MARK_OUT,
  MARK_PAD,
  RING,
  SHADOW_BELOW,
  markBox,
  pinMark,
} from "./pinMark.js";

const pin = (n: number, x: number, y: number) => ({
  n,
  rect: { x, y, width: 120, height: 40 },
});

describe("a pin's mark", () => {
  it("is drawn by the design language's sizes", () => {
    const tokens = readFileSync("src/shell/styles/tokens.css", "utf8");
    const token = (name: string) =>
      Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(tokens)?.[1]);
    expect(MARK_HEIGHT).toBe(token("--control-height-small"));
    expect(MARK_OUT).toBe(token("--space-2"));
    expect(MARK_PAD).toBe(token("--space-1"));
    // The overlay's stylesheet draws the ring and its sizes from the same
    // tokens, and leaves where the mark is to `pinMark`.
    const css = readFileSync("src/pageOverlay/pageOverlay.css", "utf8");
    const rule = /\.browser-pin-mark \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("height: var(--control-height-small)");
    expect(rule).toContain(`0 0 0 ${String(RING)}px`);
    expect(rule).not.toContain("margin");
  });

  it("sits its spacing out from the element's corner, kept inside the page", () => {
    expect(pinMark(pin(1, 100, 50))).toEqual({
      x: 92,
      y: 42,
      width: 20,
      height: 20,
    });
    expect(pinMark(pin(1, -30, -200))).toMatchObject({ x: 1, y: 1 });
    // A wider number, a wider mark.
    expect(pinMark(pin(123, 100, 50)).width).toBe(3 * 7 + 2 * MARK_PAD);
  });
});

describe("the box that shows a mark", () => {
  it("holds the mark, its ring and its shadow", () => {
    const mark = pinMark(pin(2, 100, 50));
    const box = markBox(pin(2, 100, 50), 800, 600);
    expect(box).toEqual({
      x: mark.x - RING,
      y: mark.y - RING,
      width: mark.width + 2 * RING,
      height: mark.height + RING + SHADOW_BELOW,
    });
  });

  it("is cut to the page, and is none for an element below it", () => {
    expect(markBox(pin(1, 790, 50), 800, 600)).toMatchObject({
      x: 780,
      width: 20,
    });
    expect(markBox(pin(1, 100, 900), 800, 600)).toBeUndefined();
  });
});
