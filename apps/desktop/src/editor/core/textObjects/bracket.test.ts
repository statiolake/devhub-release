/**
 * `i( a( ib ab i{ a{ iB aB i[ a[ i< a<` (`:help i(`), with counts, nested and
 * quoted brackets, `:help i{` on whole lines, visual extension and N cursors.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("i( a( and b", () => {
  it("takes the text inside or the pair", () => {
    vim("f(a, |b)").keys("di(").is("f(|)");
    vim("f(a, |b)").keys("dib").is("f(|)");
    vim("f(a, |b)").keys("di)").is("f(|)");
    vim("f(a, |b)").keys("da(").is("|f");
    vim("f(a, |b)").keys("dab").is("|f");
    vim("f(a, |b)").keys("yi(").is("f(|a, b)");
    expect(vim("f(a, |b)").keys("yi(").register('"')).toEqual({
      type: "char",
      values: [["a, b"]],
    });
  });

  it("works on either bracket", () => {
    vim("f|(a, b)").keys("di(").is("f(|)");
    vim("f(a, b|)").keys("di(").is("f(|)");
    vim("f|(a, b)").keys("da(").is("|f");
  });

  it("nests", () => {
    vim("((a) (|b))").keys("di(").is("((a) (|))");
    vim("((a) |(b))").keys("di(").is("((a) (|))");
    vim("foo(b|ar)").keys("da(").is("fo|o");
    vim("(a (b) |c)").keys("di(").is("(|)");
  });

  it("looks for the open bracket whatever the quotes, and for its close as % does", () => {
    vim('f(a, |g, "d (e")').keys("di(").is("f(|)");
    vim("f(|a, ')', b)").keys("di(").is("f(|)");
    vim("|f(a, ')', b)").keys("f(d%").is("|f");
    expect(vim('f("a)", |b)').keys("di(").engine.lastFailed).toBe(true);
    vim('f(")|", b)').keys("di(").is('f(")|", b)');
    vim("f('(', |x)").keys("di(").is("f('(|)");
    vim('say " (|a b)').keys("di(").is('say " (|)');
  });

  it("does not count a bracket after a backslash", () => {
    vim("(|a \\\\) b)").keys("di(").is("(|)");
    vim("(x \\\\(a |b)").keys("di(").is("(|)");
    vim("|\\\\(a (b)\\\\)").keys("di(").is("\\\\(a (|)\\\\)");
    // two backslashes are one, and escape nothing
    vim("(|a \\\\\\\\) b)").keys("di(").is("(|) b)");
    vim("<x \\\\> |y>").keys("di<lt>").is("<|>");
  });

  it("fails where there is no pair", () => {
    expect(vim("a|b").keys("di(").engine.lastFailed).toBe(true);
    expect(vim("(a|b").keys("di(").engine.lastFailed).toBe(true);
    expect(vim("a|b)").keys("di(").engine.lastFailed).toBe(true);
    vim("a|b").keys("di(").is("a|b");
  });

  it("changes", () => {
    vim("f(a, |b)").keys("ci(Z<Esc>").is("f(|Z)");
  });
});

describe("i{ a{ B", () => {
  it("takes the text inside or the pair", () => {
    vim("x{a|b}y").keys("ci{Z<Esc>").is("x{|Z}y");
    vim("x{a|b}y").keys("daB").is("x|y");
    vim("x{a|b}y").keys("diB").is("x{|}y");
    vim("x{a|b}y").keys("da}").is("x|y");
  });

  it("takes whole lines where the brackets are on lines of their own", () => {
    vim("if {\n  a;\n  |b;\n}").keys("di{").is("if {\n|}");
    vim("if {\n  a;\n  |b;\n}").keys("diB").is("if {\n|}");
    vim("if {\n  a;\n  |b;\n  }").keys("di{").is("if {\n  |}");
    vim("if {\n  a;\n  |b;\n}\nz").keys("di{").is("if {\n|}\nz");
    expect(vim("if {\n  a;\n  |b;\n}").keys("yi{").register('"')).toEqual({
      type: "line",
      values: [["  a;", "  b;"]],
    });
  });

  it("takes characters where the text is not whole lines", () => {
    vim("{a;\n  |b;\n}").keys("di{").is("|{\n}");
    vim("{\n  a; |b; }").keys("di{").is("{\n|}");
    vim("{\n  a;\n  b;|}").keys("di{").is("{\n|}");
  });

  it("leaves blank lines before the close bracket out", () => {
    vim("{\n  a;\n  \n|}").keys("di{").is("{\n|  \n}");
  });

  it("takes an empty text", () => {
    vim("{|}").keys("di{").is("{|}");
    vim("{|\n}").keys("di{").is("{\n|}");
    vim("{|}").keys("ci{x<Esc>").is("{|x}");
  });

  it("changes the lines", () => {
    vim("if {\n  a;\n  |b;\n}").keys("ci{Z<Esc>").is("if {\n  |Z\n}");
  });

  it("around takes the lines of the brackets as text", () => {
    vim("a {\n  |b;\n}\nc").keys("da{").is("a| \nc");
  });
});

describe("i[ and i<", () => {
  it("takes the text inside or the pair", () => {
    vim("a\\[b|c\\]d").keys("di]").is("a\\[|\\]d");
    vim("a\\[b|c\\]d").keys("di[").is("a\\[|\\]d");
    vim("a\\[b|c\\]d").keys("da[").is("a|d");
    vim("a\\[1, \\[2, |3\\]\\]").keys("ci[x<Esc>").is("a\\[1, \\[|x\\]\\]");
    vim("a<b|c>d").keys("di<").is("a<|>d");
    vim("a<b|c>d").keys("da>").is("a|d");
    vim("a<b<|c>>d").keys("d2i<").is("a<|>d");
  });
});

describe("text objects take counts", () => {
  it("takes the count-th pair out", () => {
    vim("f(a, (|b))").keys("d2i(").is("f(|)");
    vim("f(a, (|b))").keys("2di(").is("f(|)");
    vim("((a) (|b))").keys("2di(").is("(|)");
    vim("((a) (|b))").keys("d2a(").is("|");
    vim("x{(a, |b)}").keys("d2i{").is("x{(a, |b)}");
  });

  it("fails where there are not so many pairs", () => {
    expect(vim("f(a, |b)").keys("d2i(").engine.lastFailed).toBe(true);
    vim("f(a, |b)").keys("d2i(").is("f(a, |b)");
  });
});

describe("in visual mode", () => {
  it("selects, then the next pair out", () => {
    vim("f((a[b]))").keys("i(").is("f(([a|b]))");
    vim("f((a[b]))").keys("i(i(d").is("f(|)");
    vim("f(([a|b]))").keys("i(d").is("f(|)");
    vim("f(a, ([b]))").keys("a(a(d").is("|f");
    vim("f(a, ([b]))").keys("2i(d").is("f(|)");
  });

  it("makes the mode linewise for whole lines", () => {
    const v = vim("if {\n  a;\n  [b];\n}").keys("i{");
    v.isMode("visualLine");
    v.keys("d").is("if {\n|}");
  });

  it("works at every cursor", () => {
    vim("(a[|bc]) (d[‖ef])").keys("i(d").is("(|) (‖)");
  });
});

describe("with no pair around the cursor", () => {
  it("takes the next one, on a later line too", () => {
    vim("|foo(bar)").keys("di(").is("foo(|)");
    vim("|foo(bar)").keys("ci(x<Esc>").is("foo(|x)");
    vim("|foo(bar)").keys("da)").is("fo|o");
    vim("|f() {\n  a;\n}").keys("ci{b<Esc>").is("f() {\n  |b\n}");
    vim("|x = {1, 2}").keys("vi{").is("x = {[1, |2]}");
    vim("|x <a>").keys("di>").is("x <|>");
  });

  it("a count goes that many brackets in", () => {
    vim("|f(a)(b(c))").keys("d2i(").is("f(a)(b(|))");
  });

  it("fails where none follows, and never for an extended selection", () => {
    vim("(a) |b").keys("di(").is("(a) |b");
    vim("|ab (c)").keys("vli(").is("[a|b] (c)");
  });
});

describe("at every cursor", () => {
  it("takes each cursor's own pair; a cursor with none gets no target", () => {
    vim("(a|b) (c‖d)").keys("di(").is("(|) (‖)");
    vim("f(a|) g(b‖)").keys("da(").is("f| ‖g");
    vim("(a|b) x (c‖d)").keys("ci(Z<Esc>").is("(|Z) x (‖Z)");
    vim("(a|b) ‖x").keys("di(").is("(|) ‖x");
  });

  it("merges cursors in the same pair", () => {
    vim("(a|b‖c)").keys("di(").is("(|)");
  });
});
