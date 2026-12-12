/**
 * `gu gU g~ g?`, their doubled forms, `~` and editor.tilde_operator. Ported from
 * devhubVim's "gu gU g~ g? and their doubled forms" and the `~` cases of
 * "o O A I x r J". The motions are stand-ins under their exact ids.
 */

import { describe, expect, it } from "vitest";
import type { MotionResult } from "../context";
import { defineMotion } from "../registry";
import { vim as harness } from "../testing/vim";
import type { Pos } from "../types";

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
const right = defineMotion({
  id: "right",
  keys: ["l"],
  type: "exclusive",
  run(ctx, cursor, count): Pos | undefined {
    const { lineNumber, column } = cursor.head;
    const max = ctx.buffer.getLineMaxColumn(lineNumber);
    if (column >= max) return undefined;
    return { lineNumber, column: Math.min(max, column + count) };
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
    return { lineNumber, column: 1 };
  },
});
const vim = (text: string, options?: Record<string, boolean>) =>
  harness(text, { entries: [wordForward, right, down], options });

describe("gu gU g~ g? and their doubled forms", () => {
  it("with a motion", () => {
    vim("|FOO BAR").keys("guw").is("|foo BAR");
    vim("|foo bar").keys("gUw").is("|FOO bar");
    vim("|foo bar").keys("g~w").is("|FOO bar");
    vim("|abc def").keys("g?w").is("|nop def");
    vim("|ab cd").keys("g~lw.").is("Ab |Cd");
  });

  it("the doubled forms are linewise and keep the cursor", () => {
    vim("f|oo bar").keys("gUU").is("F|OO BAR");
    vim("f|oo bar").keys("gUgU").is("F|OO BAR");
    vim("|FOO BAR").keys("guu").is("|foo bar");
    vim("|aBc").keys("g~~").is("|AbC");
    vim("|abc").keys("g??").is("|nop");
    vim("|abc").keys("g?g?").is("|nop");
    vim("|ab\ncd\nef").keys("2gUU").is("|AB\nCD\nef");
    vim("|ab\ncd\nef").keys("gUj").is("|AB\nCD\nef");
  });

  it("a backward target moves the cursor to its start", () => {
    vim("ab|cd").keys("gUh").is("a|Bcd");
  });

  it("a failing motion fails the command", () => {
    const v = vim("|a").keys("gUj");
    expect(v.engine.lastFailed).toBe(true);
    v.is("|a");
  });

  it("visual mode and a count", () => {
    vim("[|ab] cd").keys("gU").is("|AB cd");
    vim("[|ab\ncd]").keys("g~").is("|AB\nCD");
  });

  it("undo is one step; . repeats", () => {
    vim("|ab\ncd").keys("gUUj.").is("AB\n|CD");
    vim("|ab").keys("gUUu").is("|ab");
  });
});

describe("~", () => {
  it("switches count characters and moves past them", () => {
    vim("|aB").keys("~~").is("A|b");
    vim("|ab cd").keys("3~").is("AB |cd");
    vim("|ab").keys("5~").is("A|B");
    vim("|ab cd").keys("~.").is("AB| cd");
  });

  it("does nothing on an empty line", () => {
    vim("|").keys("~").is("|");
  });

  it("visual ~ switches the selection", () => {
    vim("[|aB]c").keys("~").is("|Abc");
  });
});

describe("editor.tilde_operator", () => {
  it("~ takes a motion, ~~ is the line", () => {
    vim("|ab cd", { "editor.tilde_operator": true }).keys("~w").is("|AB cd");
    vim("a|b cd", { "editor.tilde_operator": true }).keys("~~").is("A|B CD");
    vim("|ab cd", { "editor.tilde_operator": true }).keys("g~~").is("|AB CD");
    vim("[|ab] cd", { "editor.tilde_operator": true }).keys("~").is("|AB cd");
  });

  it("is off by default: ~ is the action", () => {
    vim("|ab cd").keys("~").is("A|b cd");
    vim("|ab cd").keys("~w").is("Ab |cd");
  });
});

describe("case at N cursors", () => {
  it("gU with a motion at every cursor, in one undo step", () => {
    const v = vim("|aa bb\n|cc dd\n‖ee ff").keys("gUw");
    v.is("|AA bb\n|CC dd\n‖EE ff");
    v.keys("u").is("|aa bb\n|cc dd\n‖ee ff");
  });

  it("gUU on lines of N cursors", () => {
    vim("a|a\nb|b\n‖cc").keys("gUU").is("A|A\nB|B\n‖CC");
  });

  it("~ at every cursor, and on one line without overlap", () => {
    vim("|aa\n‖bb").keys("~").is("A|a\nB‖b");
    vim("|ab|cdef").keys("3~").is("AB|CDE|f");
  });
});
