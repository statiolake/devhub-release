/**
 * Visual-block mode: `d c r $D y p`, `I` and `A`, `O`, and blockwise puts,
 * with N cursors too. After a block insert `<Esc>` keeps one cursor per line,
 * as `docs/editor.md` "Multiple cursors" says (Vim keeps one), and a second `<Esc>`
 * collapses them to the primary.
 */

import { describe, expect, it } from "vitest";
import { vimWithVimKeys as vim } from "../vimKeys.testKit";

describe("<C-v>", () => {
  it("starts, switches and leaves blockwise visual mode", () => {
    vim("a|bc").keys("<C-v>").isMode("visualBlock").is("a[|b]c");
    vim("a|bc").keys("<C-v><C-v>").isMode("normal").is("a|bc");
    vim("a|bc").keys("v<C-v>").isMode("visualBlock");
    vim("a|bc").keys("<C-v>V").isMode("visualLine");
    vim("a|bc").keys("<C-v><Esc>").isMode("normal").is("a|bc");
  });

  it("d y c on a block", () => {
    vim("|abcd\nabcd").keys("<C-v>jld").is("|cd\ncd");
    vim("a|bcd\nab\nabcd").keys("<C-v>jjld").is("a|d\na\nad");
    vim("a|bcd\nab\nabcd").keys("<C-v>jj$D").is("|a\na\na");
    vim("|abc\nabc").keys("<C-v>jlyGo<Esc>p").is("abc\nabc\n|ab\nab");
    vim("a|bcd\nabcd").keys("<C-v>jlcX<Esc>").is("a|Xd\na|Xd");
  });

  it("N cursors: one rectangle each", () => {
    vim("|ab\ncd\n|ef\ngh").keys("<C-v>jd").is("|b\nd\n|f\nh");
    vim("|abc\n|def").keys("<C-v>ld").is("|c\n|f");
  });
});

describe("O", () => {
  it("moves to the other corner of the line", () => {
    vim("a|bc\nabc").keys("<C-v>jlOd").is("|a\na");
    vim("|abc\nabc").keys("<C-v>jlOx").is("|c\nc");
    vim("|abc def").keys("vlOd").is("|c def"); // as o
  });
});

describe("block I and A", () => {
  it("I inserts at the left edge of every line", () => {
    vim("|abc\nabc\nabc").keys("<C-v>jjIX<Esc>").is("|Xabc\n|Xabc\n|Xabc");
    vim("ab|cd\na\nabcd").keys("<C-v>jjIX<Esc>").is("ab|Xcd\na\nab|Xcd");
  });

  it("A appends after the right edge, padding short lines", () => {
    vim("|abc\nabc\nabc").keys("<C-v>jjAY<Esc>").is("a|Ybc\na|Ybc\na|Ybc");
    vim("ab|cd\na\nabcd").keys("<C-v>jjAX<Esc>").is("abc|Xd\na  |X\nabc|Xd");
  });

  it("$A appends at every line end", () => {
    vim("|ab\nabcd\na").keys("<C-v>jj$AZ<Esc>").is("ab|Z\nabcd|Z\na|Z");
  });

  it("the cursors stay after <Esc>, a second <Esc> collapses them", () => {
    const v = vim("|abc\nabc").keys("<C-v>jIX");
    v.isMode("insert");
    v.keys("<Esc>").isMode("normal").is("|Xabc\n|Xabc");
    expect(v.cursors.cursors).toHaveLength(2);
    v.keys("<Esc>").is("|Xabc\nXabc");
    expect(v.cursors.cursors).toHaveLength(1);
  });

  it("typing and <BS> go to every line", () => {
    vim("|ab\nab").keys("<C-v>jIxy<BS>z<Esc>").is("x|zab\nx|zab");
  });

  it("undo is one step and puts back the cursors the insert began with", () => {
    vim("|ab\nab").keys("<C-v>jIX<Esc>u").is("‖ab\n|ab");
  });

  it("charwise and linewise visual modes: I A are linewise", () => {
    vim("ab|c\ndef").keys("vjIX<Esc>").is("|Xabc\ndef");
    vim("ab|c\ndef").keys("VjAX<Esc>").is("abc\ndef|X");
    vim("|abc def").keys("veAX<Esc>").is("abc|X def");
    vim("ab|c\ndef").keys("vjAX<Esc>").is("abc\ndef|X");
    vim("ab|cd\nef").keys("v$AX<Esc>").is("abcd|X\nef");
  });

  it("N cursors: a rectangle each, a cursor per line", () => {
    vim("|ab\nab\n|cd\ncd").keys("<C-v>jIX<Esc>").is("|Xab\n|Xab\n|Xcd\n|Xcd");
  });
});

describe("block r", () => {
  it("replaces every character of the block", () => {
    vim("|abcd\nabcd").keys("<C-v>jlrx").is("|xxcd\nxxcd");
    vim("|abcd\nab").keys("<C-v>jllrx").is("|xxxd\nxx");
    vim("|ab\ncd").keys("Vrx").is("|xx\ncd");
    vim("|ab\ncd").keys("vjrx").is("|xx\nxd");
    vim("|ab\ncd").keys("<C-v>jrx").isMode("normal");
  });

  it("N cursors", () => {
    vim("|ab\nab\n|cd\ncd").keys("<C-v>jrx").is("|xb\nxb\n|xd\nxd");
  });
});

describe("block registers and put", () => {
  it("p and P", () => {
    vim("|ab\ncd").keys("<C-v>jy$p").is("ab|a\ncdc");
    vim("|ab\ncd").keys("<C-v>jyP").is("|aab\nccd");
    vim("|ab\ncd").keys("<C-v>jlyP").is("|abab\ncdcd");
    vim("|ab\ncd").keys("<C-v>jly$p").is("ab|ab\ncdcd");
  });

  it("pads short lines, adds lines at the end, repeats with a count", () => {
    vim("|abc\nd\ne").keys("<C-v>jly$p").is("abc|ab\nd  d\ne");
    vim("|ab\ncd").keys("<C-v>jy2P").is("|aaab\ncccd");
    vim("|ab\ncd").keys("<C-v>jyGp").is("ab\nc|ad\n c");
  });

  it("a tab the column falls in is split", () => {
    vim("|a\n\tb").keys("<C-v>jy$p").is("a|a\n \t   b");
  });

  it("gp puts the cursor after the block", () => {
    vim("|ab\ncd").keys("<C-v>jygp").is("aab\ncc|d");
  });

  it("N cursors: each puts its own block", () => {
    vim("|ab\ncd\n|ef\ngh").keys("<C-v>jy$p").is("ab|a\ncdc\nef|e\nghg");
  });
});
