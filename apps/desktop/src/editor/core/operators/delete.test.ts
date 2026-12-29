/**
 * `d` (`:help d`), with motions and counts.
 */

import { describe, expect, it } from "vitest";
import type { TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { vim as harness } from "../vim.testKit";
import { line, char } from "../registers.testKit";

// A test-only object: from the first non-blank to the end of the next line.
const twoLines = defineTextObject({
  id: "test.twoLines",
  keys: ["<F7>"],
  run(ctx, cursor): TypedRange | undefined {
    const { lineNumber } = cursor.head;
    if (lineNumber >= ctx.buffer.getLineCount()) return undefined;
    const text = ctx.buffer.getLineContent(lineNumber);
    return {
      type: "char",
      range: {
        startLineNumber: lineNumber,
        startColumn: (/^\s*/u.exec(text)?.[0].length ?? 0) + 1,
        endLineNumber: lineNumber + 1,
        endColumn: ctx.buffer.getLineMaxColumn(lineNumber + 1),
      },
    };
  },
});
const vim = (text: string) =>
  harness(text, {
    entries: [twoLines],
  });

describe("d with motions and counts", () => {
  it("cursors whose targets overlap, one of whole lines: whole lines go", () => {
    vim("|ab\nc|d\n\nx").keys("d}").is("|\nx");
  });

  it("dw, d2w, 2d3w, a count and an operator count multiply", () => {
    vim("|aa bb cc dd").keys("dw").is("|bb cc dd");
    vim("|aa bb cc dd").keys("d2w").is("|cc dd");
    vim("|a b c d e f g h").keys("2d3w").is("|g h");
    vim("aa |bb").keys("dw").is("aa| ");
  });

  it("dl dh, `x` as dl", () => {
    vim("a|bc").keys("dl").is("a|c");
    vim("a|bc").keys("dh").is("|bc");
    vim("ab|c").keys("dl").is("a|b");
    vim("a|bc").keys("2dl").is("|a");
  });

  it("d$ stops at the last character; the cursor lands on it", () => {
    vim("a|bc\nxy").keys("d$").is("|a\nxy");
    vim("|abc\nxy").keys("d$").is("|\nxy");
  });

  it("dd and a count, the last line, the only line", () => {
    vim("a\n|b\nc").keys("dd").is("a\n|c");
    vim("a\n|b\nc").keys("2dd").is("|a");
    vim("a\nb\n|c").keys("dd").is("a\n|b");
    vim("|a").keys("dd").is("|");
    vim("a\n|b\nc").keys("5dd").is("|a");
  });

  it("a count with no line below fails, as j does", () => {
    for (const keys of ["2dd", "3dd", "dj", "2yy", "2>>", "2gUU"]) {
      const v = vim("a\n|b").keys(keys).is("a\n|b");
      expect(v.engine.lastFailed, keys).toBe(true);
    }
  });

  it("is linewise when only blanks are left after it on its last line", () => {
    vim("a\n|b\n \t \nc").keys("d/ \\t<CR>").is("a\n| \t \nc");
    vim("a\n|b c\n  d  \ne").keys("d2g_").is("a\n|e");
  });

  it("dd keeps the column ('nostartofline')", () => {
    vim("ab\nc|dxyz\nef").keys("dd").is("ab\ne|f");
  });

  it("dj dk are linewise; a failing motion fails the command", () => {
    vim("a\n|b\nc\nd").keys("dj").is("a\n|d");
    vim("a\nb\n|c").keys("dk").is("|a");
    const v = vim("a\n|b").keys("dj");
    v.is("a\n|b");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("an exclusive motion ending in column 1 stops at the line end, or is linewise", () => {
    vim("a |b\nc\n\nd").keys("d}").is("a| \n\nd");
    vim("|a\nc\n\nd").keys("d}").is("|\nd");
  });

  it("a multi-line characterwise delete from the indent to a line end is linewise", () => {
    vim("a\n  |b\nc\nd").keys("d2$").is("a\n|d");
    expect(vim("a\n  |b\nc\nd").keys("d2$").register("1")).toEqual(
      line(["  b", "c"]),
    );
  });

  it("so is a text object's; a visual delete and its . stay characterwise", () => {
    vim("a\n  |b\nc\nd").keys("di<F7>").is("a\n|d");
    expect(vim("a\n  |b\nc\nd").keys("di<F7>").register("1")).toEqual(
      line(["  b", "c"]),
    );
    vim("a\n[b\n|c]\nd\ne\nf").keys("d").is("a\n|\nd\ne\nf");
    vim("a\n[b\n|c]\nd\ne\nf").keys("d.").is("a\n|\ne\nf");
    vim("[a\n|b]\nc\nd\n[e\n|f]\ng\nh").keys("d.").is("|\nd\n|\nh");
  });

  it("a forced motion or text object is never made linewise", () => {
    vim("a\n  |b\nc\nd").keys("dv2$").is("a\n  |c\nd");
    vim("a\n  |b\nc\nd").keys("dvi<F7>").is("a\n | \nd");
  });

  it("forced motions: dv, dV", () => {
    vim("|a\nb\nc").keys("dvj").is("|b\nc");
    vim("a|bc").keys("dVl").is("|");
  });

  it("text objects", () => {
    vim("aa |bb cc").keys("diw").is("aa | cc");
  });

  it("visual d", () => {
    vim("a[b|c]d").keys("d").is("a|d");
    vim("[|a\nb]\nc").keys("d").is("|\nc");
  });
});

describe("what d stores", () => {
  it('a small delete goes to "- and "", not "1', () => {
    const v = vim("|abc def").keys("dw");
    expect(v.register("-")).toEqual(char(["abc "]));
    expect(v.register('"')).toEqual(char(["abc "]));
    expect(v.register("1")).toBeUndefined();
  });

  it('a delete of lines goes to "1 and shifts down', () => {
    const v = vim("|a\nb\nc").keys("dddd");
    expect(v.register("1")).toEqual(line(["b"]));
    expect(v.register("2")).toEqual(line(["a"]));
    expect(v.register('"')).toEqual(line(["b"]));
    expect(v.register("-")).toBeUndefined();
  });

  it('a multi-line characterwise delete goes to "1', () => {
    const v = vim("a|b\ncd").keys("d2$");
    expect(v.register("1")).toEqual(char(["b", "cd"]));
  });

  it('the motions % ( ) { } ... always go to "1 as well as "-', () => {
    const v = vim("|ab\n\nc").keys("d}");
    expect(v.register("1")).toBeDefined();
    const w = vim("|abc }").keys("dw");
    expect(w.register("1")).toBeUndefined();
  });

  it('"a names a register; "A appends; "_ keeps nothing; "0 is not touched', () => {
    const v = vim("|a b c d").keys('"adw"Adw');
    expect(v.register("a")).toEqual(char(["a b "]));
    expect(v.register("1")).toBeUndefined();
    expect(vim("|a b").keys('"_dw').register('"')).toBeUndefined();
    expect(vim("|a b").keys('"_dw').register("-")).toBeUndefined();
    const y = vim("|a\nb").keys("yydd");
    expect(y.register("0")).toEqual(line(["a"]));
  });

  it("a register that is none fails the command", () => {
    const v = vim("|abc").keys('"$dl');
    v.is("|abc");
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe("d at N cursors", () => {
  it("dw at each cursor, one value each", () => {
    const v = vim("|aa bb\n|cc dd\n‖ee ff").keys("dw");
    v.is("|bb\n|dd\n‖ff");
    expect(v.register("-")).toEqual(char(["aa "], ["cc "], ["ee "]));
  });

  it("dd on lines of N cursors; cursors on one line delete it once", () => {
    vim("|a\nb\n‖c\nd").keys("dd").is("|b\n‖d");
    vim("|ab|c\nd").keys("dd").is("|d");
    const v = vim("|a\n|b\nc").keys("dd");
    expect(v.register("1")).toEqual(line(["a"], ["b"]));
  });

  it("dd on adjacent lines down to the last one: the edits touch, never overlap", () => {
    const v = vim("|a\n|b\n|c").keys("dd").is("|");
    expect(v.register("1")).toEqual(line(["a"], ["b"], ["c"]));
    vim("a\n|b\n|c").keys("dd").is("|a");
    vim("a\n|b\nc\n|d\n|e").keys("dd").is("a\n|c");
    vim("a\n|b\n|c").keys("ddu").is("a\n|b\n|c");
  });

  it("dj with cursors whose targets overlap are merged", () => {
    vim("|a\n|b\nc\nd").keys("dj").is("|d");
  });

  it("u undoes all the cursors' deletes in one step, . repeats", () => {
    vim("|aa bb\n|cc dd").keys("dwu").is("|aa bb\n|cc dd");
    vim("|a b c d\n|e f g h").keys("dw.").is("|c d\n|g h");
  });
});

describe("an inclusive motion that ends on an empty line", () => {
  it("leaves the line end", () => {
    vim("ab|c\n\nd").keys("d2$").is("a|b\nd");
    vim("ab c\n|\nd").keys("cgeX<Esc>").is("ab |X\nd");
    expect(vim("ab c\n|\nd").keys("yge").register("0")).toEqual({
      type: "char",
      values: [["c", ""]],
    });
  });
});

describe("a block on one line", () => {
  it('is a small delete, in "-', () => {
    const v = vim("|abc").keys("<C-v>ld");
    expect(v.register("-")).toEqual({ type: "block", values: [["ab"]] });
    expect(v.register("1")).toBeUndefined();
  });
});
