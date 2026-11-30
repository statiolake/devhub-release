import { describe, expect, it } from "vitest";
import { dropIndex, gapOver, stepIndex } from "./tabOrder";

describe("where a moved browser tab lands", () => {
  it("is the index it ends at: one less for a gap after its own place", () => {
    // a b c d: b (1) dropped before d (gap 3) ends at 2: a c b d.
    expect(dropIndex(1, 3)).toBe(2);
    // b dropped at the end (gap 4): a c d b.
    expect(dropIndex(1, 4)).toBe(3);
    // c (2) dropped before a (gap 0): c a b d.
    expect(dropIndex(2, 0)).toBe(0);
  });

  it("is no move at all in either gap beside it", () => {
    expect(dropIndex(1, 1)).toBeUndefined();
    expect(dropIndex(1, 2)).toBeUndefined();
  });

  it("reads the gap from which half of a tab the pointer is over", () => {
    const box = { left: 100, width: 80 };
    expect(gapOver(2, box, 110)).toBe(2);
    expect(gapOver(2, box, 170)).toBe(3);
  });

  it("steps one place by the keys, and not past either end", () => {
    expect(stepIndex(1, -1, 3)).toBe(0);
    expect(stepIndex(1, 1, 3)).toBe(2);
    expect(stepIndex(0, -1, 3)).toBeUndefined();
    expect(stepIndex(2, 1, 3)).toBeUndefined();
  });
});
