/**
 * `c` (`:help c`), with motions and counts. `cw` as `ce` is the word motion's
 * own (`ctx.operator`); the stand-in `w` here is a plain exclusive one.
 */

import { describe, expect, it } from "vitest";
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

const wordForward = defineMotion({
  id: "wordForward",
  keys: ["w"],
  type: "exclusive",
  run(ctx, cursor, count): Pos {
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
    return { lineNumber, column: 1 };
  },
});
const vim = (text: string) => harness(text, { entries: [wordForward, down] });

describe("c with motions and counts", () => {
  it("cw, c2w: delete and insert, in one undo step", () => {
    const v = vim("|aa bb cc").keys("cwX<Esc>");
    v.is("|Xbb cc");
    vim("|aa bb cc").keys("c2wX<Esc>").is("|Xcc");
    vim("|aa bb cc").keys("cwX<Esc>u").is("|aa bb cc");
  });

  it("the insert is in insert mode until <Esc>", () => {
    vim("|aa bb").keys("cw").isMode("insert");
    vim("|aa bb").keys("cwxy").is("xy|bb");
  });

  it("cl, ch, and the cursor at a line end", () => {
    vim("a|bc").keys("clX<Esc>").is("a|Xc");
    vim("ab|c").keys("clX<Esc>").is("ab|X");
    vim("a|bc").keys("chX<Esc>").is("|Xbc");
  });

  it("cc and a count: the lines become one empty line", () => {
    vim("a\n|bc\nd").keys("ccX<Esc>").is("a\n|X\nd");
    vim("|a\nb\nc").keys("2ccX<Esc>").is("|X\nc");
    vim("a\n|b").keys("cc").is("a\n|");
    vim("a\n|b").keys("cc").isMode("insert");
  });

  it("S keeps the first line's indent (autoindent)", () => {
    vim("a\n  |bc\nd").keys("SX<Esc>").is("a\n  |X\nd");
    vim("  |bc").keys("S").is("  |");
    vim("  |bc").keys("S").isMode("insert");
  });

  it("cc, counts, cj and visual lines share the indent rule", () => {
    vim("  |a\n    b\nc").keys("ccX<Esc>").is("  |X\n    b\nc");
    vim("  |a\n    b\nc").keys("2ccX<Esc>").is("  |X\nc");
    vim("|\tab\n  cd\ne").keys("3ccX<Esc>").is("\t|X");
    vim("  |a\n    b\nc").keys("cjX<Esc>").is("  |X\nc");
    vim("  |a\n    b\nc").keys("VjcX<Esc>").is("  |X\nc");
    vim("a\n  |b\nd").keys("VcX<Esc>").is("a\n  |X\nd");
  });

  it("visual R and several cursors keep each line's indent", () => {
    vim("  |a\n    b\nc").keys("VjRX<Esc>").is("  |X\nc");
    vim("  |a\nb\n    ‖c").keys("SX<Esc>").is("  |X\nb\n    ‖X");
  });

  it("ci{ over whole lines keeps the first one's indent", () => {
    vim("if {\n  a;\n    |b;\n}").keys("ci{Z<Esc>").is("if {\n  |Z\n}");
  });

  it("s and cl on an empty line, and ch at a line start, insert", () => {
    vim("a\n|\nb").keys("sx<Esc>").is("a\n|x\nb");
    vim("a\n|\nb").keys("clx<Esc>").is("a\n|x\nb");
    const v = vim("|ab").keys("ylchx<Esc>");
    v.is("|xab");
    expect(v.register('"')).toEqual({ type: "char", values: [["a"]] });
    expect(v.register("-")).toBeUndefined();
  });

  it("indent edge cases: empty, blank-only, tabs", () => {
    vim("a\n|\nb").keys("SX<Esc>").is("a\n|X\nb");
    vim("a\n   |\nb").keys("SX<Esc>").is("a\n   |X\nb");
    vim("\t |x").keys("SY<Esc>").is("\t |Y");
  });

  it("the register holds the whole line with its indent; undo is one step; . repeats", () => {
    const v = vim("  |a b\n  c").keys("S<Esc>");
    expect(v.register("1")).toEqual(line(["  a b"]));
    vim("  |a b\n  c").keys("SX<Esc>u").is("  |a b\n  c");
    vim("  |a\n    b").keys("SX<Esc>j.").is("  X\n    |X");
  });

  it("cj is linewise", () => {
    vim("|a\nb\nc").keys("cjX<Esc>").is("|X\nc");
  });

  it("a failing motion fails the command and does not enter insert mode", () => {
    const v = vim("a\n|b").keys("cj");
    v.isMode("normal");
    expect(v.engine.lastFailed).toBe(true);
    v.is("a\n|b");
  });

  it("text objects", () => {
    vim("aa |bb cc").keys("ciwX<Esc>").is("aa |X cc");
  });

  it("visual c", () => {
    vim("a[b|c]d").keys("cX<Esc>").is("a|Xd");
  });
});

describe("what c stores", () => {
  it('a small change goes to "-, lines go to "1', () => {
    expect(vim("|abc def").keys("cw<Esc>").register("-")).toEqual(
      char(["abc "]),
    );
    const v = vim("|a\nb").keys("cc<Esc>");
    expect(v.register("1")).toEqual(line(["a"]));
    expect(v.register('"')).toEqual(line(["a"]));
  });

  it('"a names a register; "_ keeps nothing', () => {
    expect(vim("|a b").keys('"acw<Esc>').register("a")).toEqual(char(["a "]));
    expect(vim("|a b").keys('"_cw<Esc>').register('"')).toBeUndefined();
  });
});

describe("c at N cursors", () => {
  it("cw types at every cursor, one value each, one undo step", () => {
    const v = vim("|aa bb\n|cc dd\n‖ee ff").keys("cwX<Esc>");
    v.is("|Xbb\n|Xdd\n‖Xff");
    expect(v.register("-")).toEqual(char(["aa "], ["cc "], ["ee "]));
    v.keys("u").is("|aa bb\n|cc dd\n‖ee ff");
  });

  it("cc at N cursors, and . repeats", () => {
    vim("|a\nb\n‖c").keys("ccX<Esc>").is("|X\nb\n‖X");
    vim("|aa bb cc\n|dd ee ff").keys("cwX<Esc>w.").is("Xbb ‖X\nXee |X");
  });
});
