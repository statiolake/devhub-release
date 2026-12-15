/**
 * `.` over every kind of change (`docs/editor.md` "Undo, change grouping and
 * `.`"). Ported from devhubVim's "c and insert, dot repeat, undo", "dot
 * repeats c s x R and visual changes on the same amount of text", `"1p...`
 * and the `.` lines of its other suites, on the real entries, with N cursors
 * added. A feature's own `.` case is in its own test file; these are the
 * ones that cross features. Cases waiting on other tasks are listed in the
 * task report, not here.
 */

import { describe, it } from "vitest";
import { vimWithVimKeys as vim } from "./testing/vimKeys";

describe(". repeats operators with their motions", () => {
  it("d with a motion, a new count replacing the recorded one", () => {
    vim("|a b c d").keys("dw..").is("|d");
    vim("|a b c d").keys("dw2.").is("|d");
    vim("|a b c d e").keys("dw3.").is("|e");
    vim("|a b c d e f").keys("d2w.").is("|e f");
    vim("|a b c d e f").keys("2dw3.").is("|f");
    vim("|a\nb\nc\nd\ne").keys("dd2.").is("|d\ne");
    vim("|a\nb\nc\nd").keys("dj.").is("|");
    vim("|a b c").keys("dw$.").is("b| ");
  });

  it("cgn repeats on the next match", () => {
    vim("|foo x foo x foo").keys("/foo<CR>NcgnX<Esc>..").is("X x X x |X");
  });

  it("the character of f and the pattern of / are part of the change", () => {
    vim("|a,b,c,d").keys("df,.").is("|c,d");
    vim("|foo bar foo bar").keys("d/bar<CR>w.").is("bar |bar");
  });

  it("paragraph and bracket motions and text objects", () => {
    vim("|a\n\nb\n\nc\n\nd").keys("d}.").is("|\nc\n\nd");
    vim("|(a) (b)").keys("di(f(.").is("() (|)");
    vim("foo (|bar) baz (qux)").keys("ci(X<Esc>f(l.").is("foo (X) baz (|X)");
  });

  it("a change made after an undo, and an undo between", () => {
    vim("|a b c d").keys("dwu.").is("|b c d");
    vim("|a b c d").keys("dw..u.").is("|d");
  });

  it("a register stays with the change", () => {
    vim("|a b c d").keys('yw"_dw.p').is("ca|  d");
  });

  it("g~ and gU, with their motions", () => {
    vim("|ab cd").keys("g~lw.").is("Ab |Cd");
    vim("|abc abc abc").keys("gUlw.").is("Abc |Abc abc");
  });

  it("> repeats on the lines it shifted", () => {
    const options = { "editor.insert_spaces": true, "editor.indent_width": 2 };
    vim("|a\nb\nc\nd", { options }).keys(">j.").is("|    a\n    b\nc\nd");
    vim("|a\nb", { options }).keys(">>j.").is("  a\n|  b");
  });
});

describe(". repeats the changes that enter insert mode", () => {
  it("c, s, S and their typed text", () => {
    vim("|foo bar baz").keys("cwX<Esc>w.").is("X |X baz");
    vim("|foo bar baz").keys("ciwX<Esc>w.").is("X |X baz");
    vim("|abc").keys("sX<Esc>l.").is("X|Xc");
    vim("|a\nb").keys("ccX<Esc>j.").is("X\n|X");
  });

  it("i a I A o O, with the keys typed, a new count replacing the count", () => {
    vim("|a\nb").keys("A;<Esc>j.").is("a;\nb|;");
    vim("|a b").keys("A;<Esc>.").is("a b;|;");
    vim("|a b\nc d").keys("Ix<Esc>j.").is("xa b\n|xc d");
    vim("|a").keys("ix<Esc>3.").is("xx|xxa");
    vim("|a b").keys("3ix<Esc>.").is("xxxx|xxa b");
    vim("|a\nb").keys("ox<Esc>j.").is("a\nx\nb\n|x");
    vim("|a\nb").keys("Ox<Esc>j.").is("x\n|x\na\nb");
    vim("|a\nb").keys("2ox<Esc>j.").is("a\nx\nx\nb\nx\n|x");
    vim("|a").keys("ix<CR>y<Esc>.").is("x\nx\n|yya");
  });

  it("R replaces again", () => {
    vim("|abcd").keys("Rxy<Esc>l.").is("xyx|y");
  });
});

describe(". repeats single-key changes", () => {
  it("x, r, ~ and J, a count replacing the count", () => {
    vim("|abcdef").keys("2x.").is("|ef");
    vim("|abcdef").keys("x3.").is("|ef");
    vim("|xaxbxc").keys("rzll.").is("za|zbxc");
    vim("|abcdef").keys("2rxl.").is("xxx|xef");
    vim("|abcd").keys("~.").is("AB|cd");
    vim("|abcd").keys("3~.").is("ABC|D");
    vim("|a\nb\nc\nd").keys("J.").is("a b| c\nd");
    vim("|a\nb\nc\nd").keys("3J.").is("a b c| d");
  });

  it("a yank is no change: . repeats the change before it", () => {
    vim("|abcdef").keys("xyl.").is("|cdef");
    vim("|abcdef").keys("xvly.").is("|cdef");
    vim("|ab\n|cd").keys("xyy.").is("‖\n|");
  });

  it("CTRL-A and CTRL-X, with the count", () => {
    vim("|1 1").keys("<C-a>w.").is("2 |2");
    vim("|1 1").keys("5<C-a>w.").is("6 |6");
    vim("|1 1").keys("5<C-a>w3.").is("6 |4");
  });
});

describe(". repeats puts", () => {
  it("p and P, with their counts", () => {
    vim("|a\nb\nc").keys("yyp.").is("a\na\n|a\nb\nc");
    vim("|a\nb\nc").keys("yy2p.").is("a\na\n|a\na\na\nb\nc");
    vim("|a\nb\nc").keys("yy2p3.").is("a\na\n|a\na\na\na\nb\nc");
    vim("|ab").keys("ylp.").is("aa|ab");
    vim("|ab cd").keys("ywP.").is("abab|  ab cd");
    vim("|a\nb\nc\nd").keys("ddp.").is("b\na\n|a\nc\nd");
  });

  it('"1p... puts the next numbered register each time', () => {
    vim("|a\nb\nc\nx").keys('dddddd"1p..').is("x\nc\nb\n|a");
    vim("|a\nb\nc\nx").keys('dddddd"1pu.u.').is("x\n|a");
  });

  it("the register of a put stays", () => {
    vim("|ab").keys('"ayl"ap.').is("aa|ab");
  });

  it("puts of a visual yank, and of a motion's yank", () => {
    vim("a|bc\nde").keys("vjyP").is("a|bc\ndebc\nde");
    vim("a|bc\nde").keys("vjyp").is("ab|bc\ndec\nde");
    vim("|foo bar").keys("yw$p").is("foo barfoo| ");
  });

  it("gp, ]p and [p", () => {
    vim("|a\nb\nc").keys("yyjgp").is("a\nb\na\n|c");
    vim("a\n|b\nc").keys("jyyk]p").is("a\nb\n|c\nc");
    vim("a\n|b\nc").keys("yyj[p").is("a\nb\n|b\nc");
  });
});

describe(". repeats a visual operator by the amount of text", () => {
  it("characterwise, linewise and over lines", () => {
    vim("|abcdef").keys("vld.").is("|ef");
    vim("|abc").keys("vd.").is("|c");
    vim("|abc abc").keys("ved.").is("|c");
    vim("|a\nb\nc\nd\ne").keys("Vjd.").is("|e");
    vim("|abc\nabc\nabc\nabc").keys("vjd.").is("|bc\nabc");
  });

  it("c, with its typed text", () => {
    vim("|ab cd ef").keys("vlcX<Esc>w.").is("X |X ef");
    vim("|abc abc").keys("vlcX<Esc>w.").is("Xc |Xc");
  });

  it("gU, y and the others of the visual kind", () => {
    vim("|abc abc abc").keys("vlgUw.").is("ABc |ABc abc");
    vim("|abcdef abcdef").keys("vlyw").is("abcdef |abcdef");
  });

  it("a block repeats as a block of the same size", () => {
    vim("|abcd\nabcd\nabcd\nabcd").keys("<C-v>jld.").is("|\n\nabcd\nabcd");
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jlcX<Esc><Esc>jj.")
      .is("Xcd\nXcd\n‖Xcd\n|Xcd");
  });

  it("block I, A and r repeat on a block of the same size", () => {
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jIX<Esc>jj.")
      .is("Xabcd\nXabcd\n‖Xabcd\n|Xabcd");
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jAX<Esc>jj.")
      .is("aXbcd\naXbcd\nab‖Xcd\nab|Xcd");
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jlrxjj.")
      .is("xxcd\nxxcd\n|xxcd\nxxcd");
    vim("|abcd\nabcd").keys("vlrx.").is("|xxcd\nabcd");
    vim("|ab\ncd\nef").keys("Vrxj.").is("xx\n|xx\nef");
  });

  it("with the cursors a block insert left, the blocks they repeat on merge", () => {
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jlcX<Esc>jj.")
      .is("Xcd\nXcd\n‖Xcd\n|Xcd");
    vim("|abcd\nabcd\nabcd\nabcd")
      .keys("<C-v>jIX<Esc><Esc>jj.")
      .is("Xabcd\nXabcd\n‖Xabcd\n|Xabcd");
  });

  it("$A repeats at every line end; a short line does not narrow the block", () => {
    vim("|ab\nabcd\nab\nabcd")
      .keys("<C-v>j$AZ<Esc><Esc>jj.")
      .is("abZ\nabcdZ\nab‖Z\nabcd|Z");
    vim("|abc\nabc\nabc\na")
      .keys("<C-v>jlAX<Esc><Esc>jj0.")
      .is("abXc\nabXc\nab‖Xc\na |X");
  });
});

describe(". with N cursors", () => {
  it("repeats the change at every cursor", () => {
    vim("|a b\n|c d").keys("dw.").is("‖\n|");
    vim("|a b\n|c d").keys("cwX<Esc>w.").is("X ‖X\nX |X");
    vim("|a b\n|c d").keys("A;<Esc>.").is("a b;‖;\nc d;|;");
    vim("|a\n|b\n|c").keys("ix<Esc>.").is("‖xxa\n|xxb\n|xxc");
    vim("|a\n|b\n|c").keys("ylp.").is("aa‖a\nbb|b\ncc|c");
  });

  it("repeats a visual operator at every cursor", () => {
    vim("|a b\n|c d").keys("vld.").is("‖\n|");
    vim("|ab\nab\n|cd\ncd").keys("<C-v>jrxl.").is("x‖x\nxx\nx|x\nxx");
  });
});

describe(". of an insert that deleted with CTRL-W", () => {
  it("A<C-w>X<Esc>j. deletes the word before the line's end there too", () => {
    vim("|foo bar\nbaz qux").keys("A<C-w>X<Esc>j.").is("foo X\nbaz |X");
  });

  it("N cursors", () => {
    vim("|foo bar\n|baz qux\nab cd\nef gh")
      .keys("A<C-w>X<Esc>")
      .is("foo |X\nbaz |X\nab cd\nef gh")
      .keys("jj.")
      .is("foo X\nbaz X\nab |X\nef |X");
  });
});
