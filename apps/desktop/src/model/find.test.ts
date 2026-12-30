import { describe, expect, it } from "vitest";
import { asCompared, foldCase, isWholeWord, nextMatch } from "./find.js";

describe("asCompared", () => {
  it("finds a letter whose lower case is longer by itself", () => {
    const loose = { caseSensitive: false };
    expect(asCompared("ABC İx", loose)).toContain(asCompared("İX", loose));
  });
});

describe("finding text", () => {
  it("folds case offset for offset", () => {
    expect(foldCase("ABC İx")).toBe("abc İx");
    expect(foldCase("ABC İx")).toHaveLength("ABC İx".length);
  });

  it("takes a whole word where no letter, digit or _ joins it", () => {
    const text = "parse parser re-parse _parse 𝒳parse";
    const found: number[] = [];
    for (
      let at = nextMatch(text, "parse", true, 0);
      at >= 0;
      at = nextMatch(text, "parse", true, at + 5)
    )
      found.push(at);
    expect(found).toEqual([0, 16]);
  });

  it("asks nothing of an edge of the query that is no word", () => {
    expect(isWholeWord("a--b", 1, 2)).toBe(true);
    expect(isWholeWord("日本語", 0, 2)).toBe(false);
  });
});
