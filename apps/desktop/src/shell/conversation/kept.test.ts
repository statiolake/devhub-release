/** What is kept of what was drawn (`kept.ts`): how much, and what is made anew. */

import { describe, expect, it, vi } from "vitest";
import { KeptDrawings } from "./kept";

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
