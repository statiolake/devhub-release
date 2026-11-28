import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy";

const positions = (q: string, c: string, path = true) =>
  fuzzyMatch(q, c, { path })?.positions;

const ranked = (q: string, items: readonly string[]) =>
  fuzzyFilter(q, items, (s) => s, { path: true }).map((r) => r.item);

describe("fuzzyMatch", () => {
  it("matches a subsequence and gives its positions", () => {
    expect(positions("abc", "a-b-c", false)).toEqual([0, 2, 4]);
    expect(fuzzyMatch("abd", "abc")).toBeUndefined();
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, positions: [] });
  });

  it("is smart case: lower case ignores case, upper case does not", () => {
    expect(positions("readme", "README.md")).toEqual([0, 1, 2, 3, 4, 5]);
    expect(fuzzyMatch("ReadMe", "README.md")).toBeUndefined();
    expect(positions("RM", "README.md")).toEqual([0, 4]);
    expect(fuzzyMatch("RM", "readme.md")).toBeUndefined();
  });

  it("prefers word starts, segments and camel humps to the first occurrence", () => {
    // `fb` takes the word start and the hump of fooBar, not `fab`.
    expect(positions("fb", "xfab_fooBar", false)).toEqual([5, 8]);
    expect(positions("mt", "src/main_test.ts", false)).toEqual([4, 9]);
    expect(positions("ct", "core/text.ts", false)).toEqual([0, 5]);
  });

  it("prefers consecutive characters", () => {
    expect(positions("bar", "b_a_r_bar", false)).toEqual([6, 7, 8]);
  });

  it("matches a term in the basename alone when it can, with positions in the whole path", () => {
    expect(positions("ed", "editor/page/main.tsx")).toEqual([0, 1]);
    expect(positions("main", "src/main/editor/main.tsx")).toEqual([
      16, 17, 18, 19,
    ]);
    // Not in the basename: the folders are used.
    expect(positions("srcm", "src/main.ts")).toEqual([0, 1, 2, 4]);
  });

  it("splits terms at blanks: every one must match, positions joined", () => {
    expect(positions("pa ma", "editor/page/main.tsx")).toEqual([7, 8, 12, 13]);
    expect(fuzzyMatch("pa zz", "editor/page/main.tsx")).toBeUndefined();
  });

  it("keeps UTF-16 indices for text beyond ASCII", () => {
    expect(positions("メモ", "docs/日本語メモ.md")).toEqual([8, 9]);
  });
});

describe("fuzzyFilter", () => {
  it("ranks a basename match above a match through the folders", () => {
    expect(
      ranked("fuzzy", [
        "src/fuzzy/zzz/index.ts",
        "docs/f/u/z/z/y.md",
        "src/editor/core/fuzzy.ts",
        "src/editor/core/fuzzy.test.ts",
      ]),
    ).toEqual([
      "src/editor/core/fuzzy.ts",
      "src/editor/core/fuzzy.test.ts",
      "src/fuzzy/zzz/index.ts",
      "docs/f/u/z/z/y.md",
    ]);
  });

  it("orders ties by length, then as given; an empty query keeps the order", () => {
    expect(ranked("a", ["b/a.ts", "a.ts", "c/a.ts"])).toEqual([
      "a.ts",
      "b/a.ts",
      "c/a.ts",
    ]);
    expect(ranked("", ["zz/z", "y", "x"])).toEqual(["zz/z", "y", "x"]);
  });

  it("drops what does not match", () => {
    expect(ranked("xyz", ["abc", "x/y/z", "xyz.ts"])).toEqual([
      "xyz.ts",
      "x/y/z",
    ]);
  });
});
