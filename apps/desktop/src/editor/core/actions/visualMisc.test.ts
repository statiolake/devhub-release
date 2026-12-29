/**
 * Visual `J gJ u U r p P * # <C-a> <C-x> g<C-a> g<C-x>` and the operators
 * that already act on selections (`> < = gq ~`), with N cursors too.
 * Visual `@` is in `macro.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("J gJ", () => {
  it("joins the selected lines", () => {
    vim("|a\n  b\nc\nd").keys("VjjJ").is("a b| c\nd");
    vim("|a\n  b\nc").keys("VjgJ").isMode("normal").is("a|  b\nc");
    vim("|a\nb\nc").keys("vJ").is("a| b\nc");
    vim("a\nb\n|c").keys("VJ").is("a\nb\n|c");
    expect(vim("a\nb\n|c").keys("VJ").engine.lastFailed).toBe(true);
  });
  it("N cursors join their own lines", () => {
    vim("|a\nb\nc\n|d\ne").keys("VJ").is("a| b\nc\nd| e");
    vim("|a\nb\n|c\nd").keys("VjJ").is("a| b\nc| d");
  });

  it("a linewise selection however made: upward, by a text object, by the view, and .", () => {
    vim("a\nb\n|c").keys("VkJ").is("a\nb| c");
    vim("|a\nb\n\nd").keys("VipJ").is("a| b\n\nd");
    vim("|a\nb\nc").keys("VGJ").is("a b| c");
    vim("|a\nb\nc\nd\ne").keys("VjJj.").is("a b\nc| d\ne");
    const v = vim("|ab\ncd\nef").keys("V");
    v.engine.handleViewCursors({
      cursors: [
        {
          anchor: { lineNumber: 1, column: 1 },
          head: { lineNumber: 2, column: 3 },
        },
      ],
      primary: 0,
    });
    v.isMode("visualLine").keys("J").is("ab| cd\nef");
  });
});

describe("u U ~", () => {
  it("change the case of the selection", () => {
    vim("|ABC DEF").keys("veu").isMode("normal").is("|abc DEF");
    vim("|abc def").keys("veU").is("|ABC def");
    vim("|aBc").keys("vl~").is("|Abc");
    vim("|AB\nCD").keys("VjU").is("|AB\nCD");
    vim("|AB\nCD").keys("Vju").is("|ab\ncd");
  });
  it("N cursors", () => {
    vim("|ab\n|cd").keys("vlU").is("|AB\n|CD");
  });
});

describe("> < = gq", () => {
  it("act on the selection, a count repeats", () => {
    const o = {
      options: { "editor.indent_width": 2, "editor.insert_spaces": true },
    };
    vim("|a\nb", o).keys("Vj>").is("|  a\n  b");
    vim("|a\nb", o).keys("Vj2>").is("|    a\n    b");
    vim("  |a\n  b", o).keys("Vj<").is("|a\nb");
    vim("|a\n|b\nc", o).keys("V>").is("|  a\n|  b\nc");
  });
});

describe("p P", () => {
  it("p replaces the selection and keeps it in the unnamed register", () => {
    vim("|foo bar").keys("yiwwviwp").is("foo fo|o");
    vim("|foo bar").keys("yiwwviwp0viwp").is("ba|r foo");
    vim("|foo bar").keys("yiwwviwP0viwP").is("fo|o foo");
  });
  it("a linewise register in a characterwise selection", () => {
    vim("|a\nb c").keys("yyjwvp").is("a\nb \n|a\n");
  });
  it("linewise selection", () => {
    vim("|a\nb\nc").keys("yyjVp").is("a\n|a\nc");
    vim("|ab\nc").keys("ylVp").is("|a\nc");
    vim("|a\nb\nc").keys("yyjjVjp").is("a\nb\n|a");
  });
  it("counts", () => {
    vim("|a b").keys("ylwvp").is("a |a");
    vim("|a b").keys("ylwv2p").is("a a|a");
  });
  it("N cursors", () => {
    vim("|a x\n|b y").keys("ylwvp").is("a |a\nb |b");
  });
});

describe("* #", () => {
  it("search for the selected text", () => {
    vim("|a.b x a.b").keys("vll*").is("a.b x |a.b");
    vim("a.b x |a.b").keys("vll#").is("|a.b x a.b");
    vim("|a.b x axb").keys("vll*").is("|a.b x axb");
  });
  it("n repeats it", () => {
    vim("|ab ab ab").keys("vl*n").is("ab ab |ab");
  });
  it("N cursors each find their own", () => {
    vim("|ab ab\n|ab ab").keys("vl*").is("ab |ab\nab |ab");
  });
  it("fails when there is no other match, with wrapscan off", () => {
    vim("|ab cd", { options: { "editor.wrap_scan": false } })
      .keys("vl*")
      .is("a|b cd");
  });
});

describe("CTRL-A CTRL-X g CTRL-A g CTRL-X", () => {
  it("add to the first number of each line", () => {
    vim("|0\n0\n0").keys("VG<C-a>").is("|1\n1\n1");
    vim("|0\n0\n0").keys("VGg<C-a>").is("|1\n2\n3");
    vim("|5 5\n5 5").keys("Vj3<C-x>").is("|2 5\n2 5");
    vim("|0\nx\n0").keys("VGg<C-a>").is("|1\nx\n2");
  });
  it("a characterwise selection covers its part", () => {
    vim("1 |2 3").keys("vl<C-a>").is("1 |3 3");
    vim("|1 2 3").keys("vl<C-a>").is("|2 2 3");
  });
  it("fails with no number", () => {
    vim("|a\nb").keys("Vj<C-a>").is("|a\nb");
  });
  it("N cursors", () => {
    vim("|1\n2\n|7\n8").keys("Vj<C-a>").is("|2\n3\n|8\n9");
  });
});

describe("p over a block, and of one", () => {
  it("one line of text goes in every row the block reaches", () => {
    vim("|X abc\n  def\n\n  ghi")
      .keys("ylw<C-v>3jp")
      .is("X |Xbc\n  Xef\n\n  Xhi");
  });

  it("lines go below the block, or above it with P", () => {
    vim("|X\nab\ncd").keys("yyj<C-v>jp").is("X\nb\nd\n|X");
    vim("|X\nab\ncd").keys("yyj<C-v>jP").is("X\n|X\nb\nd");
  });

  it("a block goes row by row, the rows left over below", () => {
    vim("|12ab\n34cd\n56ef").keys("<C-v>jlyll<C-v>jlp").is("12|12\n3434\n56ef");
    vim("|12ab\n34cd\n56ef").keys("<C-v>jlyllvlp").is("12|12\n3434cd\n56ef");
    vim("|1a\n2b\n3c").keys("<C-v>jylV").keys("p").is("|1\n2\n2b\n3c");
  });

  it("a row left over inside what another cursor replaces goes after it", () => {
    const v = vim("‖abc\nde|f\nghi").keys("<C-v>jyvjp");
    expect(v.buffer.getValue()).toBe("aefd\n  i");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("abc\ndef\nghi");
  });
});
