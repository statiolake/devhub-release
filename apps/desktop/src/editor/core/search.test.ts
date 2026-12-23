import { describe, expect, it } from "vitest";
import type { Lines } from "./buffer";
import { findMatch, matchesIn, mayCrossLines, type FoundMatch } from "./search";
import type { Pos } from "./types";

function linesOf(text: string): Lines & { getVersionId(): number } {
  const lines = text.split("\n");
  return {
    getLineCount: () => lines.length,
    getLineContent: (n) => lines[n - 1],
    getVersionId: () => 1,
  };
}

/** The search as it was, over the whole text joined: the reference the line-by-line one must agree with. */
function wholeText(
  text: string,
  pattern: string,
  from: Pos,
  backwards: boolean,
  wrap: boolean,
): FoundMatch | undefined {
  const starts = [0];
  for (let i = 0; i < text.length; i++)
    if (text[i] === "\n") starts.push(i + 1);
  const pos = (offset: number): Pos => {
    let l = 0;
    while (l + 1 < starts.length && starts[l + 1] <= offset) l++;
    return { lineNumber: l + 1, column: offset - starts[l] + 1 };
  };
  const here = starts[from.lineNumber - 1] + from.column - 1;
  const at = (i: number) => {
    const code = text.codePointAt(i);
    return i + (code !== undefined && code > 0xffff ? 2 : 1);
  };
  const regex = new RegExp(pattern, "gmu");
  const found = (m: RegExpExecArray, wrapped: boolean): FoundMatch => ({
    match: { start: pos(m.index), end: pos(m.index + m[0].length) },
    wrapped,
  });
  if (!backwards) {
    regex.lastIndex = at(here);
    const next = regex.exec(text);
    if (next) return found(next, false);
    if (!wrap) return undefined;
    regex.lastIndex = 0;
    const first = regex.exec(text);
    return first ? found(first, true) : undefined;
  }
  let before: RegExpExecArray | undefined;
  let last: RegExpExecArray | undefined;
  for (let m = regex.exec(text); m; m = regex.exec(text)) {
    if (m.index < here) before = m;
    last = m;
    regex.lastIndex = at(m.index);
  }
  if (before) return found(before, false);
  if (!wrap) return undefined;
  return last && found(last, true);
}

const TEXTS = [
  "foo bar\nbaz foo\n\nfoo",
  "aaa\naa\na\n",
  "x😀y\n😀\nxy😀",
  "word word\n  word\nend",
  "",
];

/** Patterns that stay on a line: searched line by line. */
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
    for (const p of ONE_LINE) expect(mayCrossLines(p), p).toBe(false);
    for (const p of [
      "a\\nb",
      "\\s",
      "\\S+",
      "\\W",
      "\\D",
      "[^a]",
      "[\\s]",
      "[\0-z]",
      "\\x0a",
      "\\u000a",
      "\\cJ",
      "\\p{Cc}",
      "\\P{L}",
      "a\nb",
    ])
      expect(mayCrossLines(p), p).toBe(true);
  });

  it("finds what the search over the whole text finds, from every place, both ways, wrapping or not", () => {
    for (const text of TEXTS) {
      const lines = linesOf(text);
      for (const pattern of ONE_LINE) {
        for (let l = 1; l <= lines.getLineCount(); l++) {
          const length = lines.getLineContent(l).length;
          for (let c = 1; c <= length + 1; c++) {
            for (const backwards of [false, true]) {
              for (const wrap of [false, true]) {
                const from = { lineNumber: l, column: c };
                expect(
                  findMatch(lines, pattern, true, from, backwards, wrap),
                  `${pattern} in ${JSON.stringify(text)} from ${String(l)}:${String(c)}${backwards ? " back" : ""}${wrap ? " wrap" : ""}`,
                ).toEqual(wholeText(text, pattern, from, backwards, wrap));
              }
            }
          }
        }
      }
    }
  });

  it("lists the matches on some lines only, a multi-line pattern's too", () => {
    const lines = linesOf("foo\nfoo foo\nbar\nfoo");
    const at = (pattern: string, first: number, last: number) =>
      matchesIn(lines, pattern, true, first, last).map((m) => [
        m.start.lineNumber,
        m.start.column,
      ]);
    expect(at("foo", 2, 3)).toEqual([
      [2, 1],
      [2, 5],
    ]);
    expect(at("o\\nb", 1, 4)).toEqual([[2, 7]]);
    expect(at("o\\nb", 3, 4)).toEqual([]);
    expect(at("x*", 1, 4)).toEqual([]);
  });
});
