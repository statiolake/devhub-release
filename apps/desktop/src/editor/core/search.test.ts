import { describe, expect, it } from "vitest";
import type { Lines } from "./buffer";
import { findMatch, matchesIn, mayCrossLines } from "./search";

function linesOf(text: string): Lines & { getVersionId(): number } {
  const lines = text.split("\n");
  return {
    getLineCount: () => lines.length,
    getLineContent: (n) => lines[n - 1],
    getVersionId: () => 1,
  };
}

/** `pattern`, finding the same, as one that may cross a line break: searched over the whole text. */
const overWhole = (pattern: string) => `(?:${pattern}|(?!)\\n)`;

const TEXTS = [
  "foo bar\nbaz foo\n\nfoo",
  "aaa\naa\na\n",
  "x😀y\n😀\nxy😀",
  "word word\n  word\nend",
  "",
];

const ONE_LINE = [
  "foo",
  "a",
  "a*",
  "^",
  "$",
  "^a",
  "a$",
  "\\bword\\b",
  "(?<=o)o",
  "(?<!a)a",
  "(?=a)",
  "😀",
  ".",
  "[ab]",
  "x|y",
  "\\w+",
];

describe("search, line by line", () => {
  it("tells the patterns that may cross a line break", () => {
    // `\s`, `[^a]` and the like hold no line break: only a name of it does.
    for (const p of [
      ...ONE_LINE,
      "\\s",
      "\\S+",
      "\\W",
      "\\D",
      "[^a]",
      "[\\s]",
      "[\0-z]",
      "\\p{Cc}",
      "\\P{L}",
    ])
      expect(mayCrossLines(p), p).toBe(false);
    for (const p of ["a\\nb", "\\x0a", "\\u000a", "\\cJ", "a\nb"])
      expect(mayCrossLines(p), p).toBe(true);
  });

  it("finds what the search over the whole text finds, from every place, both ways, wrapping or not", () => {
    for (const text of TEXTS) {
      const lines = linesOf(text);
      for (const pattern of ONE_LINE) {
        expect(mayCrossLines(overWhole(pattern))).toBe(true);
        for (let l = 1; l <= lines.getLineCount(); l++) {
          const length = lines.getLineContent(l).length;
          for (let c = 1; c <= length + 1; c++) {
            for (const backwards of [false, true]) {
              for (const wrap of [false, true]) {
                const from = { lineNumber: l, column: c };
                expect(
                  findMatch(
                    lines,
                    { pattern, matchCase: true },
                    from,
                    backwards,
                    wrap,
                  ),
                  `${pattern} in ${JSON.stringify(text)} from ${String(l)}:${String(c)}${backwards ? " back" : ""}${wrap ? " wrap" : ""}`,
                ).toEqual(
                  findMatch(
                    lines,
                    { pattern: overWhole(pattern), matchCase: true },
                    from,
                    backwards,
                    wrap,
                  ),
                );
              }
            }
          }
        }
      }
    }
  });

  it("lists the matches on some lines only, a multi-line pattern's too", () => {
    const lines = linesOf("foo\nfoo foo\nbar\nfoo");
    const at = (pattern: string, start: number, end: number) =>
      matchesIn(lines, { pattern, matchCase: true }, { start, end }).map(
        (m) => [m.startLineNumber, m.startColumn],
      );
    expect(at("foo", 2, 3)).toEqual([
      [2, 1],
      [2, 5],
    ]);
    expect(at("o\\nb", 1, 4)).toEqual([[2, 7]]);
    expect(at("o\\nb", 3, 4)).toEqual([]);
    expect(at("x*", 1, 4)).toEqual([]);
  });
});
