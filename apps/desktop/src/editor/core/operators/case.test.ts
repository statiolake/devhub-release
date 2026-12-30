import { describe, expect, it } from "vitest";
import { vim as harness } from "../vim.testKit";

const vim = (text: string, options?: Record<string, boolean>) =>
  harness(text, { options });

describe("gu gU g~ g? and their doubled forms", () => {
  it("with a motion", () => {
    vim("|FOO BAR").keys("guw").is("|foo BAR");
    vim("|foo bar").keys("gUw").is("|FOO bar");
    vim("|foo bar").keys("g~w").is("|FOO bar");
    vim("|abc def").keys("g?w").is("|nop def");
    vim("|ab cd").keys("g~lw.").is("Ab |Cd");
  });

  it("the doubled forms are linewise, the cursor no further right than the last line's first non-blank", () => {
    vim("f|oo bar").keys("gUU").is("|FOO BAR");
    vim("f|oo bar").keys("gUgU").is("|FOO BAR");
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
    vim("|a😀bc").keys("3~").is("A😀B|c");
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
    vim("a|b cd", { "editor.tilde_operator": true }).keys("~~").is("|AB CD");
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
    vim("a|a\nb|b\n‖cc").keys("gUU").is("|AA\n|BB\n‖CC");
  });

  it("~ at every cursor, and on one line without overlap", () => {
    vim("|aa\n‖bb").keys("~").is("A|a\nB‖b");
    vim("|ab|cdef").keys("3~").is("AB|CDE|f");
  });

  it("gu gU change one character to one, `ß` alone to two (Vim's)", () => {
    vim("|ßﬁŉΐᾳ").keys("gUU").is("|SSﬁŉΐᾼ");
    vim("|ΟΔΟΣ İ").keys("guu").is("|οδοσ i");
  });
});

describe("~ on an empty line", () => {
  it("fails, and stops what was to come after it", () => {
    vim("|\nab").keys(":norm ~ix<CR>").is("|\nab");
  });
});

describe("cursors nearer than what they reach", () => {
  it("text two of them reach is changed once", () => {
    vim("f|oo b|ar").keys("g~0").is("‖FOO B|ar");
  });
});
