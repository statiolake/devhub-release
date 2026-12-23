/** What is kept of what was drawn (`kept.ts`): how much, and what is made anew. */

import { describe, expect, it, vi } from "vitest";
import { KeptByKey, KeptDrawings } from "./kept";

describe("Kept", () => {
  it("lets go of the one unused the longest", () => {
    const kept = new KeptByKey<number>(2);
    kept.set("a", 1);
    kept.set("b", 2);
    kept.get("a");
    kept.set("c", 3);
    expect([kept.get("a"), kept.get("b"), kept.get("c")]).toEqual([
      1,
      undefined,
      3,
    ]);
  });
});

describe("KeptDrawings", () => {
  it("draws a key once, and has it at once from then on", async () => {
    const drawings = new KeptDrawings<string>(2);
    const make = vi.fn(() => Promise.resolve("picture"));
    const first = drawings.render("a", make, () => false);
    expect(drawings.drawn("a")).toBeUndefined();
    expect(drawings.render("a", make, () => false)).toBe(first);
    await first;
    expect(drawings.drawn("a")).toBe("picture");
    expect(make).toHaveBeenCalledTimes(1);
  });

  it("makes one that is not to be kept anew", async () => {
    const drawings = new KeptDrawings<string>(2);
    const make = vi.fn(() => Promise.resolve("no library"));
    await drawings.render("a", make, () => true);
    expect(drawings.drawn("a")).toBeUndefined();
    await drawings.render("a", make, () => true);
    expect(make).toHaveBeenCalledTimes(2);
  });
});
