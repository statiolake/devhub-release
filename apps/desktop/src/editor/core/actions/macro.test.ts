/**
 * `@:` reads the register `":`, which the command line fills after each line;
 * these tests fill it themselves.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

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

  it("a macro and its count are one undo step, and u goes back to where it ran", () => {
    // Recorded, its commands are typed ones.
    vim("|a b c").keys("qqdwdwq").keys("u").is("|b c");
    vim("|a b c d e").keys("qqdwdwq").keys("@q").keys("u").is("|c d e");
    vim("|a\nb\nc\nd").keys("qqddq").keys("2@q").keys("u").is("|b\nc\nd");
    vim("|aa\nbb\ncc\ndd").keys("qqjxq").keys("k2@qu").is("|aa\nb\ncc\ndd");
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
  it("asked for by its name, waits for its register as its key does", () => {
    const v = vim("|abc");
    const entry = v.services!.registry.action("macroRecord");
    v.engine.act(entry);
    expect(v.engine.recording).toBeUndefined();
    v.keys("a");
    expect(v.engine.recording).toBe("a");
    v.keys("x");
    v.engine.act(entry);
    expect(v.engine.recording).toBeUndefined();
    expect(v.register("a")).toEqual({ type: "char", values: [["x"]] });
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

  it("leaves visual mode, and a line where it fails is passed over", () => {
    const v = vim("|a\nb\nc").keys("qqA;<Esc>q").keys("Vjj@q");
    v.isMode("normal");
    const w = vim("|ab\n\nef").keys("qqxq").keys("Vjj@q");
    w.is("\n\n|f");
    vim("|ab").keys("qqfzq").keys("V@q").is("|ab");
  });
});

it("m and q are visual mode's too: the mark set, the recording ended there", () => {
  const v = vim("|abc").keys("vlmx").isMode("visual");
  v.keys("<Esc>0`x").is("a|bc");
  vim("|abc").keys("qavq<Esc>@ad").is("|bc");
});

describe("the unnamed register", () => {
  it("stays what it was when a macro is recorded", () => {
    vim("|xy").keys("xqa~qp").is("Y|x");
  });
});
