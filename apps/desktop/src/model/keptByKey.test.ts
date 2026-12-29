import { describe, expect, it } from "vitest";
import { KeptByKey } from "./keptByKey.js";

describe("KeptByKey", () => {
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
