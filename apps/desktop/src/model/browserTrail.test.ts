/** A tab's Back and Forward as they are kept (`browserTrail.ts`). */

import { describe, expect, it } from "vitest";
import { readTrail, trailOf } from "./browserTrail.js";

const A = "https://a.test/";
const B = "https://b.test/";
const C = "http://c.test/";

describe("a tab's trail", () => {
  it("is the web pages round the one it is on, and none where there is no other", () => {
    expect(trailOf([A, "about:blank", B, C], 2, B)).toEqual({
      urls: [A, B, C],
      at: 1,
    });
    expect(trailOf(["about:blank", A], 1, A)).toBeUndefined();
    expect(trailOf([A, B], 1, "file:///a.html")).toBeUndefined();
  });

  it("has a page asked for and not come yet after the one it is on", () => {
    expect(trailOf([A, B], 0, C)).toEqual({ urls: [A, C], at: 1 });
  });

  it("is no longer than a browser's own history, the nearest pages kept", () => {
    const urls = Array.from({ length: 80 }, (_, n) => `https://a.test/${n}`);
    const kept = trailOf(urls, 60, urls[60]!);
    expect(kept?.urls).toHaveLength(50);
    expect(kept?.urls[kept.at]).toBe(urls[60]);
  });

  it("is read back whole, or not at all", () => {
    expect(readTrail({ urls: [A, B], at: 1 })).toEqual({ urls: [A, B], at: 1 });
    for (const bad of [
      { urls: [A, "file:///etc/passwd"], at: 0 },
      { urls: [A, B], at: 2 },
      { urls: [A, B], at: 0.5 },
      { urls: A, at: 0 },
      null,
    ])
      expect(readTrail(bad)).toBeUndefined();
  });
});
