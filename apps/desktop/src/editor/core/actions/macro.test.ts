/**
 * Macros. Ported from devhubVim's "macros record commands, typed text and
 * ex lines" and "v_@ runs a register on every line", with N cursors added.
 * `@:` reads the register `":`, which the ex command line (F11) fills after
 * each line; these tests fill it themselves.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("q and @", () => {
  it("record keys, @ runs them, @@ again", () => {
    const v = vim("|a\nb\nc").keys("qaA;<Esc>jq");
    v.is("a;\n|b\nc");
    v.keys("@a").is("a;\nb;\n|c");
    v.keys("@@").is("a;\nb;\nc|;");
  });

  it("the register holds the keys in Vim notation", () => {
    const v = vim("|a b").keys("qaxA<lt>b<Esc>q");
    expect(v.register("a")).toEqual({
      type: "char",
      values: [["xA<lt>b<Esc>"]],
    });
  });

  it("a count runs it that many times", () => {
    vim("|a b c d e f").keys("qqdwq2@q").is("|d e f");
    vim("|a b c d e f").keys("qqdwq3@q").is("|e f");
  });

  it("an IME commit is recorded as its text", () => {
    const v = vim("|a").keys("qaA");
    v.commit("日本").keys("<Esc>q");
    expect(v.register("a")?.values[0][0]).toBe("A日本<Esc>");
    v.keys("@a").is("a日本日|本");
  });

  it("find and a character argument", () => {
    vim("|a,b,c").keys("qsf,xq@s").is("ab|c");
  });

  it("qA appends to the register", () => {
    const v = vim("|abcdef").keys("qaxq").keys("qAxq");
    expect(v.register("a")?.values[0][0]).toBe("xx");
    v.keys("@a").is("|ef");
  });

  it("an empty register fails", () => {
    const v = vim("|a").keys("@z");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.error).toBe(true);
    const w = vim("|a").keys("@@");
    expect(w.engine.lastFailed).toBe(true);
  });

  it("a yanked register runs as a macro", () => {
    vim("|dwx\na b c d").keys('"ayiwj@a').is("dwx\n| c d");
    // a linewise register ends in a line end, which is Enter
    vim("|x\ny\nz").keys('"ayyj@a').is("x\n\n|z");
  });

  it("a macro stops at the first command that fails, and so does its count", () => {
    vim("|a1\nb1\nc1").keys("qqxjq").keys("5@q").is("1\n1\n|1");
    vim("|a b c d").keys("qqfbxq").keys("5@q").is("a | c d");
    // a motion whose count runs out fails: the x after it does not run
    const v = vim("|a b c d e").keys("qq3wxq").keys("$@q");
    v.is("a b c  |e");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("a macro is no repeatable change; . repeats the last change inside", () => {
    vim("|a b c d").keys("qqdwq@q.").is("|d");
    vim("|a b c d e").keys("qqdwq@q@@.").is("|e");
  });

  it("changes in a macro are undone one command at a time", () => {
    vim("|a b c").keys("qqdwdwq").keys("u").is("|b c");
    vim("|a b c d").keys("qqdwq").keys("@q").keys("u").is("|b c d");
  });

  it("with N cursors the macro runs once, each command at every cursor", () => {
    vim("|ab\n|cd").keys("qqxq").is("‖b\n|d");
    vim("|ab\n|cd").keys("qqxq@q").is("‖\n|");
    vim("|a b\n|c d").keys("qqdwq").keys("u").is("‖a b\n|c d");
  });
});

describe("Q", () => {
  it("runs the last recorded register", () => {
    vim("|a b c d e f").keys("qwdwqqxxq").keys("Q").is("|c d e f");
    vim("|a b c d").keys("qwdwq").keys("Q").is("|c d");
  });
  it("fails before any recording", () => {
    expect(vim("|a").keys("Q").engine.lastFailed).toBe(true);
  });
});

describe("@:", () => {
  it("runs the last ex line again", () => {
    const v = vim("|1\n2\n3\n4\n5");
    v.services?.registers.setReadOnly(":", "3");
    v.keys("@:").is("1\n2\n|3\n4\n5");
    v.keys("gg@@").is("1\n2\n|3\n4\n5");
  });
  it("fails with none", () => {
    expect(vim("|a").keys("@:").engine.lastFailed).toBe(true);
  });
});

describe("visual @", () => {
  it("runs the register on each selected line", () => {
    vim("|a\nb\nc").keys("qqA;<Esc>qjVj@q").is("a;\nb;\nc|;");
    vim("|a\nb\nc").keys("qqA;<Esc>qjvj@q").is("a;\nb;\nc|;");
  });

  it("starts each line at its first column", () => {
    vim("|ab\ncd\nef").keys("qqxq").keys("Vjj@q").is("\nd\n|f");
  });

  it("N selections: the lines of each", () => {
    vim("|a\nb\n|c\nd").keys("qqA;<Esc>q").keys("V@q").is("a;;\nb\nc;|;\nd");
  });

  it("leaves visual mode, and a failure stops the lines", () => {
    const v = vim("|a\nb\nc").keys("qqA;<Esc>q").keys("Vjj@q");
    v.isMode("normal");
    const w = vim("|ab\n\nef").keys("qqxq").keys("Vjj@q");
    expect(w.engine.lastFailed).toBe(true);
    w.is("\n|\nef");
  });
});
