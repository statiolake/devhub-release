/**
 * `y` (`:help y`), with motions and counts. The registers are read directly,
 * with no put.
 */

import { describe, expect, it } from "vitest";
import type { MotionResult } from "../context";
import { defineMotion } from "../registry";
import { vim as harness } from "../vim.testKit";
import type { Pos, RegisterValue } from "../types";

const char = (...values: string[][]): RegisterValue => ({
  type: "char",
  values,
});
const line = (...values: string[][]): RegisterValue => ({
  type: "line",
  values,
});

// Stand-ins for the motions, under their exact ids.
const wordForward = defineMotion({
  id: "wordForward",
  keys: ["w"],
  type: "exclusive",
  run(ctx, cursor, count): Pos | MotionResult | undefined {
    const { lineNumber } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    let at = cursor.head.column - 1;
    for (let i = 0; i < count; i++) {
      const next = text.slice(at).search(/\s\S/u);
      if (next < 0) return { lineNumber, column: text.length + 1 };
      at += next + 1;
    }
    return { lineNumber, column: at + 1 };
  },
});
const down = defineMotion({
  id: "down",
  keys: ["j"],
  type: "linewise",
  wantX: "keep",
  run(ctx, cursor, count): Pos | undefined {
    const lineNumber = cursor.head.lineNumber + count;
    if (lineNumber > ctx.buffer.getLineCount()) return undefined;
    return { lineNumber, column: cursor.head.column };
  },
});
const up = defineMotion({
  id: "up",
  keys: ["k"],
  type: "linewise",
  wantX: "keep",
  run(_ctx, cursor, count): Pos | undefined {
    const lineNumber = cursor.head.lineNumber - count;
    if (lineNumber < 1) return undefined;
    return { lineNumber, column: cursor.head.column };
  },
});
const lineEnd = defineMotion({
  id: "lineEnd",
  keys: ["$"],
  type: "inclusive",
  wantX: "eol",
  run(ctx, cursor, count): Pos | undefined {
    const lineNumber = cursor.head.lineNumber + count - 1;
    if (lineNumber > ctx.buffer.getLineCount()) return undefined;
    const n = ctx.buffer.getLineContent(lineNumber).length;
    return { lineNumber, column: Math.max(1, n) };
  },
});
const paragraphForward = defineMotion({
  id: "paragraphForward",
  keys: ["}"],
  type: "exclusive",
  run(ctx, cursor): Pos {
    let l = cursor.head.lineNumber + 1;
    while (
      l <= ctx.buffer.getLineCount() &&
      ctx.buffer.getLineContent(l) !== ""
    )
      l++;
    if (l > ctx.buffer.getLineCount())
      return {
        lineNumber: ctx.buffer.getLineCount(),
        column: ctx.buffer.getLineMaxColumn(ctx.buffer.getLineCount()),
      };
    return { lineNumber: l, column: 1 };
  },
});
const vim = (text: string) =>
  harness(text, {
    entries: [wordForward, down, up, lineEnd, paragraphForward],
  });

describe("y with motions and counts", () => {
  it("yw, y2w: the text stays, the cursor goes to the start", () => {
    const v = vim("|aa bb cc").keys("yw");
    v.is("|aa bb cc");
    expect(v.register("0")).toEqual(char(["aa "]));
    expect(vim("|aa bb cc").keys("y2w").register("0")).toEqual(
      char(["aa bb "]),
    );
  });

  it("a backward yank moves the cursor to its start", () => {
    vim("abc|d").keys("yh").is("ab|cd");
    expect(vim("abc|d").keys("2yh").register("0")).toEqual(char(["bc"]));
  });

  it("yy, 2yy, yj: linewise, the cursor keeps its place", () => {
    const v = vim("a\nb|c\nd").keys("yy");
    v.is("a\nb|c\nd");
    expect(v.register("0")).toEqual(line(["bc"]));
    expect(vim("|a\nb\nc").keys("2yy").register("0")).toEqual(line(["a", "b"]));
    expect(vim("|a\nb\nc").keys("yj").register("0")).toEqual(line(["a", "b"]));
    vim("a\n|b").keys("yk").is("|a\nb");
    vim("ab\ncd|e").keys("yk").is("a|b\ncde");
  });

  it('yy does not shift the numbered registers; "" and "0 hold it', () => {
    const v = vim("|a").keys("yy");
    expect(v.register("1")).toBeUndefined();
    expect(v.register('"')).toEqual(line(["a"]));
  });

  it("a failing motion fails the command and yanks nothing", () => {
    const v = vim("|a").keys("yj");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.register("0")).toBeUndefined();
  });

  it('registers: "a, "A appends, "_, "+', () => {
    const v = vim("|a b c").keys('"ayw"Ayw');
    expect(v.register("a")).toEqual(char(["a a "]));
    expect(v.register("0")).toBeUndefined();
    expect(vim("|a b").keys('"_yw').register("0")).toBeUndefined();
    expect(vim("|a b").keys('"+yw').clipboard).toBe("a ");
    expect(vim("|a").keys('"+yy').clipboard).toBe("a\n");
  });

  it("of lines goes where the motion landed, or to the start of the object", () => {
    harness("a\nbc\nd|e").keys("yip").is("|a\nbc\nde");
    harness("  ab\nc|d").keys("y-").is("  |ab\ncd");
  });

  it("text objects and visual y", () => {
    expect(vim("aa |bb").keys("yiw").register("0")).toEqual(char(["bb"]));
    const v = vim("a[b|c]d").keys("y");
    v.is("a|bcd");
    expect(v.register("0")).toEqual(char(["bc"]));
  });
});

describe("y at N cursors", () => {
  it("one value per cursor, in order, and every cursor goes to its start", () => {
    const v = vim("a|b\ncd|e\nf‖g").keys("yh");
    v.is("|ab\nc|de\n‖fg");
    expect(v.register("0")).toEqual(char(["a"], ["d"], ["f"]));
  });

  it("yy at N cursors", () => {
    const v = vim("|a\nb\n‖c").keys("yy");
    expect(v.register("0")).toEqual(line(["a"], ["c"]));
    v.is("|a\nb\n‖c");
  });
});

describe("'[ and '] after a yank", () => {
  it("are the first and the last character yanked", () => {
    vim("|foo bar baz").keys("wyw0`]").is("foo bar| baz");
    vim("|foo bar baz").keys("wye0`]").is("foo ba|r baz");
    vim("|foo bar baz").keys("wyw$`[").is("foo |bar baz");
    vim("|ab\ncd\nef").keys("yj`]").is("ab\nc|d\nef");
    vim("a|b\ncd").keys("yy`[").is("|ab\ncd");
    vim("|abc\nabc").keys("<C-v>jly`]").is("abc\na|bc");
  });

  it("N cursors: from the first target's start to the last one's end", () => {
    vim("|ab cd\n|ef gh").keys("yw`]").is("ab cd\nef| gh");
    vim("|ab cd\n|ef gh").keys("yw`[").is("|ab cd\nef gh");
  });
});

describe("'[ and '] after a linewise put", () => {
  it("are the lines put, first character to last", () => {
    harness("a|b\nc").keys("yyp`[").is("ab\n|ab\nc");
    harness("a|b\nc").keys("2yyp`]").is("ab\nab\n|c\nc");
    harness("a\nb|c").keys("yyP`]").is("a\nb|c\nbc");
    expect(harness("a|b\nc").keys("yyP`[v`]y").register("0")).toEqual(
      char(["ab"]),
    );
  });
});
