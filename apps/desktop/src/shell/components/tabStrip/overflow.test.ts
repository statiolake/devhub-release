import { describe, expect, it } from "vitest";
import { kept } from "./TabStrip";

describe("the tab strip's overflow", () => {
  it("drops the tabs furthest from the current one first, the later of two as far", () => {
    expect([...kept(5, 2, 0)]).toEqual([0, 1, 2, 3, 4]);
    expect([...kept(5, 2, 1)]).toEqual([0, 1, 2, 3]);
    expect([...kept(5, 2, 2)]).toEqual([1, 2, 3]);
    expect([...kept(5, 0, 3)]).toEqual([0, 1]);
  });

  it("never drops the current tab", () => {
    expect([...kept(3, 2, 9)]).toEqual([2]);
  });
});
