import { describe, it } from "vitest";
import { vimWithVimKeys as vim } from "../vimKeys.testKit";

describe("i a I A gI", () => {
  it("I goes to the first non-blank, gI to column 1, A to the end", () => {
    vim("  fo|o  bar").keys("Ix<Esc>").is("  |xfoo  bar");
    vim("  fo|o  bar").keys("gIx<Esc>").is("|x  foo  bar");
    vim("  fo|o  bar").keys("Ax<Esc>").is("  foo  bar|x");
    vim("   |").keys("Ix<Esc>").is("   |x");
    vim("|").keys("Ax<Esc>").is("|x");
  });

  it("a on a line end and an empty line", () => {
    vim("fo|o").keys("ax<Esc>").is("foo|x");
    vim("|").keys("ax<Esc>").is("|x");
  });

  it("a count types the insert that many times, in one undo step", () => {
    vim("a|b").keys("3Ix<Esc>").is("xx|xab");
    vim("a|b").keys("3Ax<Esc>").is("abxx|x");
    vim("a|b").keys("2gIxy<Esc>").is("xyx|yab");
    vim("a|b").keys("3Ax<Esc>u").is("a|b");
  });

  it("dot enters again where the command puts the cursor now", () => {
    vim("|abc").keys("ax<Esc>.").is("ax|xbc");
    vim("|ab\ncd").keys("Ax<Esc>j.").is("abx\ncd|x");
    vim("|ab\n  cd").keys("Ix<Esc>j.").is("xab\n  |xcd");
    vim("|ab").keys("2ax<Esc>.").is("axxx|xb");
  });

  it("N cursors: dot enters at every cursor", () => {
    vim("|abc\n|def").keys("ax<Esc>.").is("ax|xbc\ndx|xef");
    vim("|ab\n|cd").keys("Ax<Esc>.").is("abx|x\ncdx|x");
    vim("a|b\n c|d").keys("Ix<Esc>.").is("|xxab\n |xxcd");
  });

  it("N cursors: every cursor enters at its own line", () => {
    vim("a|b\nc|d").keys("Ax<Esc>").is("ab|x\ncd|x");
    vim("a|b\nc|d").keys("Ix<Esc>").is("|xab\n|xcd");
  });
});

describe("gi", () => {
  it("inserts where insert mode stopped, and as i before any insert", () => {
    vim("|abc\ndef").keys("ixy<Esc>jgiz<Esc>").is("xy|zabc\ndef");
    vim("a|bc").keys("gix<Esc>").is("a|xbc");
    vim("|a\nb").keys("Ax<Esc>jgi2y<Esc>").is("ax2|y\nb");
  });

  it("N cursors: gi collapses to one cursor at the mark", () => {
    vim("|a\nb").keys("ix<Esc>jgiy<Esc>").is("x|ya\nb");
    vim("|a\n|b").keys("gix<Esc>").is("|xa\n|xb");
  });
});

describe("o O", () => {
  it("o opens a line below with the line's indent", () => {
    vim("  |a\nb").keys("ox<Esc>").is("  a\n  |x\nb");
    vim("  a|b\nc").keys("ox<Esc>").is("  ab\n  |x\nc");
    vim("a|b").keys("ox<Esc>").is("ab\n|x");
    vim("a|b\nc").keys("o<Esc>").is("ab\n|\nc");
  });

  it("O opens a line above with the line's indent", () => {
    vim("  |a").keys("Ox<Esc>").is("  |x\n  a");
    vim("  a|b\nc").keys("Ox<Esc>").is("  |x\n  ab\nc");
    vim("a|b").keys("Ox<Esc>").is("|x\nab");
    vim("a\nb|c").keys("Ox<Esc>").is("a\n|x\nbc");
  });

  it("counts open that many lines, in one undo step", () => {
    vim("|a\nb").keys("3ox<Esc>").is("a\nx\nx\n|x\nb");
    vim("|a\nb").keys("3Ox<Esc>").is("x\nx\n|x\na\nb");
    vim("  |a").keys("2Ox<Esc>").is("  x\n  |x\n  a");
    vim("|a\nb").keys("3ox<Esc>u").is("|a\nb");
  });

  it("a count's repetitions of O break the line after the text typed", () => {
    vim("|a").keys("2Oa<CR>b<Esc>").is("a\nb\na\n|b\na");
    vim("|a").keys("2Ox<Esc>u").is("|a");
  });

  it("dot opens another line", () => {
    vim("|a\nb").keys("ox<Esc>.").is("a\nx\n|x\nb");
    vim("|a\nb").keys("Ox<Esc>.").is("|x\nx\na\nb");
    vim("  |a").keys("Ox<Esc>.").is("  |x\n  x\n  a");
    vim("|a\nb").keys("3ox<Esc>.").is("a\nx\nx\nx\nx\nx\n|x\nb");
    vim("|a").keys("2Ox<Esc>.").is("x\nx\n|x\nx\na");
  });

  it("N cursors: dot opens a line at every cursor", () => {
    vim("|a\n|b").keys("ox<Esc>.").is("a\nx\n|x\nb\nx\n|x");
    vim("|a\n|b").keys("Ox<Esc>.").is("|x\nx\na\n|x\nx\nb");
    vim("|a\n|b").keys("Ox<Esc>.uu").is("|a\n|b");
  });

  it("N cursors: every cursor opens its own line, as one undo step", () => {
    vim("|a\n|b").keys("ox<Esc>").is("a\n|x\nb\n|x");
    vim("|a\n|b").keys("Ox<Esc>").is("|x\na\n|x\nb");
    vim("|a\n|b").keys("ox<Esc>u").is("|a\n|b");
  });
});

describe("u after an insert", () => {
  it("goes back to where o and O were typed", () => {
    vim("a|bc\nd").keys("ox<Esc>u").is("a|bc\nd");
    vim("abc\nd|e").keys("Ox<Esc>u").is("abc\nd|e");
    vim("a|bc\nd").keys("ox<Esc>jux").is("a|c\nd");
    vim("|ab\nc|d").keys("ox<Esc>u").is("|ab\nc|d");
  });

  it("goes there again after a redo, and a later change has its own place", () => {
    vim("a|bc\nd").keys("ox<Esc>u<C-r>u").is("a|bc\nd");
    vim("a|bc\nd").keys("ox<Esc>u$xu").is("ab|c\nd");
  });
});

describe("`[ after an insert", () => {
  it("is where the typing began", () => {
    vim("a|bc\nd").keys("oxy<Esc>`[").is("abc\n|xy\nd");
    vim("a|bc\nd").keys("Oxy<Esc>`[").is("|xy\nabc\nd");
    vim("a|bc\nd").keys("ccxy<Esc>`[").is("|xy\nd");
    vim("  a|bc").keys("Ixy<Esc>`[").is("  |xyabc");
    vim("a|bc").keys("Axy<Esc>`[").is("abc|xy");
  });
});
