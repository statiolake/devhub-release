import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("i_CTRL-W", () => {
  it("deletes the word before the cursor, blanks first", () => {
    vim("foo ba|r").keys("a<C-w>X<Esc>").is("foo |X");
    vim("foo bar| ").keys("a<C-w>X<Esc>").is("foo |X");
    vim("foo.ba|r").keys("a<C-w>X<Esc>").is("foo.|X");
    vim("foo|.").keys("a<C-w>X<Esc>").is("foo|X");
  });

  it("goes past where the insert began", () => {
    vim("foo ba|r").keys("a<C-w>X<Esc>").is("foo |X");
    vim("|foo bar").keys("A<C-w>X<Esc>").is("foo |X");
  });

  it("at column 1 joins with the line above", () => {
    vim("ab\n|cd").keys("i<C-w>X<Esc>").is("ab|Xcd");
  });

  it("fails at the start of the buffer", () => {
    vim("|ab").keys("i<C-w>X<Esc>").is("|Xab");
  });

  it("closes the undo step first", () => {
    vim("|x")
      .keys("ifoo bar<C-w>baz<Esc>")
      .is("foo ba|zx")
      .keys("u")
      .is("foo bar|x")
      .keys("u")
      .is("|x");
  });

  it("N cursors: each deletes its own word", () => {
    vim("foo| bar\nbaz| qux").keys("i<C-w>X<Esc>").is("|X bar\n|X qux");
  });

  it("N cursors in one word delete it once", () => {
    vim("ab|c|d").keys("a<C-w>X<Esc>").is("|X");
  });

  it("is repeated by . and a count, typing on where it left the cursors", () => {
    vim("|abc def\nabc def").keys("A<C-w>X<Esc>j.").is("abc X\nabc |X");
    vim("foo bar|").keys("2A<C-w>X<Esc>").is("foo |X");
  });

  it("N cursors: . repeats it at each", () => {
    vim("ab c|d\nab c|d\nab cd\nab cd")
      .keys("A<C-w>X<Esc>jj.")
      .is("ab X\nab X\nab |X\nab |X");
  });
});

describe("i_CTRL-U", () => {
  it("deletes what the insert typed on the line", () => {
    vim("foo bar|").keys("a baz<C-u>X<Esc>").is("foo bar|X");
  });

  it("deletes the line before the cursor except the indent", () => {
    vim("  foo ba|r").keys("i<C-u>X<Esc>").is("  |Xr");
    vim("  foo bar|").keys("a<C-u>X<Esc>").is("  |X");
  });

  it("inside the indent deletes the indent before the cursor", () => {
    vim("   |  a").keys("i<C-u>X<Esc>").is("|X  a");
  });

  it("a second one deletes the rest of the line", () => {
    vim("foo bar|").keys("a baz<C-u><C-u>X<Esc>").is("|X");
  });

  it("at column 1 joins with the line above", () => {
    vim("ab\n|cd").keys("i<C-u>X<Esc>").is("ab|Xcd");
  });

  it("closes the undo step first", () => {
    vim("|x")
      .keys("ifoo bar<C-u>baz<Esc>")
      .is("ba|zx")
      .keys("u")
      .is("foo bar|x");
  });

  it("N cursors: each deletes what it typed", () => {
    vim("a|\nb|").keys("ixy<C-u>z<Esc>").is("|za\n|zb");
  });
});

describe("i_CTRL-H", () => {
  it("is <BS>", () => {
    vim("ab|c").keys("i<C-h><Esc>").is("|ac");
    vim("a|b\nc|d").keys("i<C-h><Esc>").is("|b\n|d");
  });
});

describe("i_CTRL-R", () => {
  it("inserts a register", () => {
    vim("|foo").keys('yiwA <C-r>"<Esc>').is("foo fo|o");
    // `".` is what it typed; `.` reads the register again.
    const v = vim("|foo bar").keys('yiwA <C-r>"!<Esc>');
    expect(v.register(".")?.values).toEqual([[" foo!"]]);
    v.keys("0wyiw.").is("foo bar foo! bar|!");
    vim("|foo bar").keys('"ayiwA<C-r>a<Esc>').is("foo barfo|o");
  });

  it("a linewise register comes with its line end", () => {
    vim("|foo").keys("yyA<C-r>0<Esc>").is("foofoo\n|");
  });

  it("an invalid register fails", () => {
    vim("|a").keys("i<C-r>$x<Esc>").is("|xa");
  });

  it("N cursors each get their own value", () => {
    vim("|a b\n|c d").keys('yiwA<C-r>"<Esc>').is("a b‖a\nc d|c");
  });

  it("N cursors with one value all get the whole value", () => {
    vim("|a\n|b", { clipboard: "xy" }).keys("A<C-r>+<Esc>").is("ax‖y\nbx|y");
  });
});

describe("i_CTRL-O", () => {
  it("runs one normal command and goes back to insert", () => {
    vim("abc| def").keys("i<C-o>0X<Esc>").is("|Xabc def");
    vim("|abc def").keys("A<C-o>0X<Esc>").is("|Xabc def");
    vim("a|bc").keys("i<C-o>xY<Esc>").is("a|Yc");
  });

  it("goes back past the line's end after $, or when it began there", () => {
    vim("a|bc").keys("i<C-o>$Y<Esc>").is("abc|Y");
    vim("|abc").keys("A<C-o>zzY<Esc>").is("abc|Y");
    vim("|abc def").keys("A<C-o>bY<Esc>").is("abc |Ydef");
    vim("a|bc").keys("i<C-o>lY<Esc>").is("ab|Yc");
  });

  it("types at the line's end after a command that deleted up to it", () => {
    vim("ab| cd").keys("i<C-o>DY<Esc>").is("ab|Y");
    vim("a|b").keys("i<C-o>xY<Esc>").is("a|Y");
  });

  it("a command that inserts goes on as that insert, which one <Esc> ends", () => {
    const o = vim("a|b\nc").keys("i<C-o>ox<Esc>");
    o.is("ab\n|x\nc");
    o.isMode("normal");
    vim("|a b").keys("i<C-o>A!<Esc>").is("a b|!");
    vim("|ab cd").keys("i<C-o>cwX<Esc>w.").is("X |X");
    vim("|ab cd").keys("i<C-o>vecX<Esc>").is("|X cd");
  });

  it("N cursors: each goes past its own line's end", () => {
    vim("a|bc\nd|efg").keys("i<C-o>$Y<Esc>").is("abc|Y\ndefg|Y");
  });
});

describe("i_CTRL-T i_CTRL-D", () => {
  it("move the line's indent by a shiftwidth, the cursor stays on its text", () => {
    vim("a|b").keys("i<C-t>x<Esc>").is("    a|xb");
    vim("  a|b").keys("i<C-t>x<Esc>").is("    a|xb");
    vim("        a|b").keys("i<C-d>x<Esc>").is("    a|xb");
    vim("  a|b").keys("i<C-d>x<Esc>").is("a|xb");
    vim("a|b").keys("i<C-d>x<Esc>").is("a|xb");
  });

  it("use tabs without 'expandtab'", () => {
    vim("a|b", { options: { "editor.insert_spaces": false } })
      .keys("i<C-t>x<Esc>")
      .is("\ta|xb");
    vim("\ta|b", { options: { "editor.insert_spaces": false } })
      .keys("i<C-d>x<Esc>")
      .is("a|xb");
  });

  it("follow 'shiftwidth'", () => {
    vim("a|b", { options: { "editor.indent_width": 2 } })
      .keys("i<C-t><C-t>x<Esc>")
      .is("    a|xb");
  });

  it("a cursor in the indent goes to its end", () => {
    vim("  |").keys("A<C-t>x<Esc>").is("    |x");
  });

  it("N cursors on different lines and on one line", () => {
    vim("a|b\nc|d").keys("i<C-t>x<Esc>").is("    a|xb\n    c|xd");
    vim("a|b|c").keys("i<C-t>x<Esc>").is("    a|xb|xc");
  });
});

describe("i_CTRL-E i_CTRL-Y", () => {
  it("copy the character below and above", () => {
    vim("|\nabc").keys("i<C-e><C-e><Esc>").is("a|b\nabc");
    vim("abc\n|").keys("i<C-y><Esc>").is("abc\n|a");
    vim("abc\nx|").keys("a<C-y><Esc>").is("abc\nx|b");
  });

  it("use the screen column", () => {
    vim("\t|\nabcdefghij", {
      options: { "editor.insert_spaces": false, "editor.tab_width": 4 },
    })
      .keys("A<C-e><Esc>")
      .is("\t|e\nabcdefghij");
  });

  it("fail with no such character, changing nothing", () => {
    vim("abc|").keys("a<C-e>x<Esc>").is("abc|x");
    vim("|abc").keys("i<C-y>x<Esc>").is("|xabc");
    vim("ab\n|cdef").keys("A<C-y>x<Esc>").is("ab\ncdef|x");
  });

  it("N cursors each copy their own", () => {
    vim("a|b\nc|d\nxyz\nuvw").keys("i<C-e><Esc>").is("a|db\nc|yd\nxyz\nuvw");
  });
});

describe("i_CTRL-A", () => {
  it("types what the last insert typed", () => {
    vim("|x\ny").keys("ifoo<Esc>jA<C-a><Esc>").is("foox\nyfo|o");
  });

  it("fails before any insert", () => {
    vim("|a").keys("i<C-a>x<Esc>").is("|xa");
  });

  it("N cursors type it at each", () => {
    vim("|a\n|b").keys("ixy<Esc>A<C-a><Esc>").is("xyax|y\nxybx|y");
  });
});
