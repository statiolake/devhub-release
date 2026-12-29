import { describe, expect, it } from "vitest";
import { fuzzyMatch, matchNames, searchNames } from "./fuzzy.js";
import { openPicker } from "./picker.js";

const positions = (q: string, c: string, path = true) =>
  fuzzyMatch(q, c, { path })?.positions;

const ranked = (q: string, items: readonly string[]) =>
  openPicker(
    items.map((label) => ({ id: label, label })),
    { query: q },
  ).rows.map((r) => r.item.label);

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

describe("ranking (the one picker's, `picker.ts`)", () => {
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

describe("names", () => {
  it("puts a term that is the whole of a name before one that is a part", () => {
    const score = (...text: string[]) =>
      matchNames("w", text, { path: true })?.score ?? 0;
    expect(score("write", "w")).toBeGreaterThan(score("wq"));
    expect(score("src/w")).toBeGreaterThan(score("w/q"));
    expect(score("src/w")).toBeGreaterThan(score("src/wq"));
  });

  it("matches each term in the name it matches best, positions each name's", () => {
    const text = searchNames(["Claude", "devhub"]);
    expect(text).toEqual(["Claude", "devhub"]);
    expect(matchNames("claude dev", text)?.positions).toEqual(
      new Map([
        ["Claude", [0, 1, 2, 3, 4, 5]],
        ["devhub", [0, 1, 2]],
      ]),
    );
    expect(matchNames("claudedev", text)).toBeUndefined();
  });

  it("leaves out a name that is another's last path component, or said twice", () => {
    expect(searchNames(["/work/devhub", "devhub"])).toEqual(["/work/devhub"]);
    expect(searchNames(["/work/2026-12-13", "Scratch"])).toEqual([
      "/work/2026-12-13",
      "Scratch",
    ]);
    expect(searchNames(["a", "", "a"])).toEqual(["a"]);
  });
});
