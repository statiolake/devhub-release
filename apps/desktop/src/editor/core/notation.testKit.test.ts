import { describe, expect, it } from "vitest";
import type { CursorPlace, Pos } from "./types";
import { parse, print } from "./notation.testKit";
import { vim } from "./vim.testKit";

const p = (lineNumber: number, column: number): Pos => ({ lineNumber, column });
const at = (line: number, column: number): CursorPlace => ({
  head: p(line, column),
  anchor: p(line, column),
});
const sel = (anchor: Pos, head: Pos): CursorPlace => ({ head, anchor });

describe("the cursor notation", () => {
  it("one cursor, before the grapheme it is on", () => {
    expect(parse("he|llo")).toEqual({
      text: "hello",
      cursors: { cursors: [at(1, 3)], primary: 0 },
      visual: false,
    });
    expect(parse("ab\n|\ncd").cursors.cursors).toEqual([at(2, 1)]);
    expect(parse("ab|").cursors.cursors).toEqual([at(1, 3)]);
  });

  it("several cursors: the primary is ‖, or else the first", () => {
    expect(parse("a|b‖c|d").cursors).toEqual({
      cursors: [at(1, 2), at(1, 3), at(1, 4)],
      primary: 1,
    });
    expect(parse("|a\n|b").cursors.primary).toBe(0);
  });

  it("selections: inclusive, the head marked at either end", () => {
    expect(parse("[he|l]lo")).toEqual({
      text: "hello",
      cursors: { cursors: [sel(p(1, 1), p(1, 3))], primary: 0 },
      visual: true,
    });
    expect(parse("[hel]lo").cursors.cursors).toEqual([sel(p(1, 1), p(1, 3))]);
    expect(parse("[|hel]lo").cursors.cursors).toEqual([sel(p(1, 3), p(1, 1))]);
    expect(parse("h[|e]llo").cursors.cursors).toEqual([sel(p(1, 2), p(1, 2))]);
    // a line end the selection covers is the "\n" itself
    expect(parse("[ab|\n]cd").cursors.cursors).toEqual([sel(p(1, 1), p(1, 3))]);
    expect(parse("[|ab\n]cd").cursors.cursors).toEqual([sel(p(1, 3), p(1, 1))]);
    expect(parse("ab\n[|\n]").cursors.cursors).toEqual([sel(p(2, 1), p(2, 1))]);
    // the end of a text with no final line end
    expect(parse("[ab|]").cursors.cursors).toEqual([sel(p(1, 1), p(1, 3))]);
    // graphemes, not code units
    expect(parse("[a👨‍👩‍👧]").cursors.cursors).toEqual([sel(p(1, 1), p(1, 2))]);
    expect(parse("[x]y[‖z]").cursors).toEqual({
      cursors: [sel(p(1, 1), p(1, 1)), sel(p(1, 3), p(1, 3))],
      primary: 1,
    });
  });

  it("escapes", () => {
    expect(parse("a\\|b|\\[\\]\\‖\\\\")).toEqual({
      text: "a|b[]‖\\",
      cursors: { cursors: [at(1, 4)], primary: 0 },
      visual: false,
    });
  });

  it("refuses what it cannot read", () => {
    for (const bad of [
      "abc",
      "a||b",
      "a‖b‖c",
      "[ab",
      "ab]",
      "[a[b]]",
      "[]",
      "[a|bc]",
      "[|a|b]",
      "a\\b|",
    ]) {
      expect(() => parse(bad), bad).toThrow(/notation/u);
    }
  });

  it("prints what it reads", () => {
    for (const [notation, visual] of [
      ["he|llo", false],
      ["a|b‖c|d", false],
      ["[he|l]lo", true],
      ["[|hel]lo", true],
      ["[ab|\n]cd", true],
      ["[ab|]", true],
      ["h[|e]llo", true],
      ["[x]y[‖z]", true],
      ["[a👨‍👩‍👧|\n]", true],
      ["a\\|b|\\[\\]\\‖\\\\", false],
    ] as const) {
      const parsed = parse(notation);
      const printed = print(parsed.text, parsed.cursors, { visual });
      expect(parse(printed), notation).toEqual(parsed);
    }
    const one = parse("[x]y[‖z]");
    expect(print(one.text, one.cursors, { visual: true })).toBe("[|x]y[‖z]");
    const caret = parse("ab|c");
    expect(print(caret.text, caret.cursors, { visual: true })).toBe("ab[|c]");
  });

  it("a backward selection from the end of a text with no final line end is refused, with the way out", () => {
    expect(() =>
      print(
        "ab",
        { cursors: [sel(p(1, 3), p(1, 1))], primary: 0 },
        { visual: true },
      ),
    ).toThrow(/final line end/u);
  });
});

describe("the vim harness", () => {
  it("compares the buffer and its cursors as notation", () => {
    vim("a|b‖c").is("a|b‖c").isMode("normal");
    vim("[a|b]c").isMode("visual").is("[ab]c");
    vim("abc|", { mode: "insert" }).isMode("insert");
    expect(() => vim("a|bc").is("ab|c")).toThrow();
  });

  it("gives its keys to the engine: a key nothing claims cancels and changes nothing", () => {
    const v = vim("a|b").keys("<F12>");
    v.is("a|b");
    expect(v.engine.lastFailed).toBe(true);
  });
});
