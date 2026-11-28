import { describe, expect, it } from "vitest";
import {
  matcher,
  matchItem,
  parseGrepQuery,
  resultLine,
  resultListText,
  rowExcerpt,
  utf16Index,
} from "./grep";

describe("the live grep's query", () => {
  it("is all pattern without ` -- `", () => {
    expect(parseGrepQuery("foo bar")).toEqual({ pattern: "foo bar" });
    expect(parseGrepQuery("a--b")).toEqual({ pattern: "a--b" });
  });

  it("takes `-g glob` or `--glob glob` after ` -- `, as lib/grep.lua does", () => {
    expect(parseGrepQuery("useState -- -g *.tsx")).toEqual({
      pattern: "useState",
      glob: "*.tsx",
    });
    expect(parseGrepQuery("x  --  --glob !docs/**")).toEqual({
      pattern: "x",
      glob: "!docs/**",
    });
    // The first ` -- ` splits; options without a glob leave none.
    expect(parseGrepQuery("a -- b -- -g c")).toEqual({
      pattern: "a",
      glob: "c",
    });
    expect(parseGrepQuery("a -- -w")).toEqual({ pattern: "a" });
  });
});

describe("a match", () => {
  it("turns rg's byte column into UTF-16 columns", () => {
    expect(utf16Index("abc", 2)).toBe(2);
    // 日本語 is three bytes a character; 😀 four bytes, two units.
    expect(utf16Index("日本語x", 9)).toBe(3);
    expect(utf16Index("😀x", 4)).toBe(2);
    expect(utf16Index("ab", 10)).toBe(2);
  });

  it("finds its length by running the pattern again, smart case", () => {
    const text = "  // 日本語 then fuzzyMatch";
    const byte =
      new TextEncoder().encode(text.slice(0, text.indexOf("fuzzy"))).length + 1;
    const item = matchItem(
      { path: "a.ts", line: 3, column: byte, text },
      matcher("fuzzy\\w+"),
    );
    expect(item).toEqual({
      kind: "match",
      path: "a.ts",
      line: 3,
      column: text.indexOf("fuzzy") + 1,
      length: "fuzzyMatch".length,
      text,
    });
    expect(matcher("Foo")?.flags).not.toContain("i");
    expect(matcher("foo")?.flags).toContain("i");
  });

  it("has no length when JavaScript cannot read the pattern", () => {
    expect(matcher("(?P<x>a)")).toBeUndefined();
    const item = matchItem(
      { path: "a", line: 1, column: 1, text: "a" },
      matcher("(?P<x>a)"),
    );
    expect(item.length).toBe(0);
  });
});

describe("the result list", () => {
  it("is rg --vimgrep's lines, and <CR> reads one back", () => {
    const text = resultListText([
      { path: "src/a.ts", line: 2, column: 5, text: "let 日本 = 1;" },
      { path: "b:c.md", line: 10, column: 1, text: "x" },
    ]);
    expect(text).toBe("src/a.ts:2:5:let 日本 = 1;\nb:c.md:10:1:x");
    const [first] = text.split("\n");
    expect(resultLine(first)).toEqual({ path: "src/a.ts", line: 2, column: 5 });
    expect(resultLine("src/a.ts:2:8:let 日本 = 1;")).toEqual({
      path: "src/a.ts",
      line: 2,
      column: 6,
    });
    expect(resultLine("no match here")).toBeUndefined();
  });
});

describe("a row's excerpt", () => {
  it("drops the indent and starts a little before a match far in the line", () => {
    expect(rowExcerpt("    return x;", 12)).toEqual({
      text: "return x;",
      offset: 4,
      clipped: false,
    });
    const long = `${"a".repeat(100)}MATCH`;
    const cut = rowExcerpt(long, 101, 10);
    expect(cut.offset).toBe(90);
    expect(cut.clipped).toBe(true);
    expect(cut.text.startsWith("aaaaaaaaaaMATCH")).toBe(true);
  });
});
