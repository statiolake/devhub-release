import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

// Insert mode's cursor keys (`:help ins-special-special`), as Vim has them.

describe("i_<Left> i_<Right>", () => {
  it("move by a grapheme, and the typing goes on there", () => {
    vim("ab|c").keys("i<Left>X<Esc>").is("a|Xbc");
    vim("a|bc").keys("i<Right>X<Esc>").is("ab|Xc");
  });

  it("<Right> reaches the line end", () => {
    vim("ab|c").keys("i<Right>X<Esc>").is("abc|X");
  });

  it("do not leave the line (editor.which_wrap has no [ ])", () => {
    vim("ab\n|cd").keys("i<Left>X<Esc>").is("ab\n|Xcd");
    vim("a|b\ncd").keys("a<Right>X<Esc>").is("ab|X\ncd");
  });

  it("leave it with editor.which_wrap [ and ]", () => {
    vim("ab\n|cd")
      .keys(":set editor.which_wrap '[,]'<CR>i<Left>X<Esc>")
      .is("ab|X\ncd");
    vim("a|b\ncd")
      .keys(":set editor.which_wrap '[,]'<CR>a<Right>X<Esc>")
      .is("ab\n|Xcd");
  });

  it("N cursors: each moves", () => {
    vim("ab|c\nab|c").keys("i<Left>X<Esc>").is("a|Xbc\na|Xbc");
  });
});

describe("i_<Home> i_<End> i_<C-Home> i_<C-End>", () => {
  it("go to the line's start and end", () => {
    vim("  ab|c").keys("i<Home>X<Esc>").is("|X  abc");
    vim("a|bc").keys("i<End>X<Esc>").is("abc|X");
  });

  it("go to the buffer's first and last line", () => {
    vim("ab\ncd\ne|f").keys("i<C-Home>X<Esc>").is("|Xab\ncd\nef");
    vim("a|b\ncd\nef").keys("i<C-End>X<Esc>").is("ab\ncd\nef|X");
  });
});

describe("i_<Up> i_<Down>", () => {
  it("move a line, keeping the column", () => {
    vim("abc\nab|c").keys("i<Up>X<Esc>").is("ab|Xc\nabc");
    vim("ab|c\nabc").keys("i<Down>X<Esc>").is("abc\nab|Xc");
  });

  it("on a shorter line go to its end", () => {
    vim("a\nabc|").keys("A<Up>X<Esc>").is("a|X\nabc");
  });

  it("fail on the first and last line, the typing going on", () => {
    vim("a|bc").keys("i<Up>X<Esc>").is("a|Xbc");
  });
});

describe("i_<S-Left> i_<S-Right> i_<C-Left> i_<C-Right> i_<M-Left> i_<M-Right>", () => {
  it("<S-Left> <S-Right> move by words, as b and w", () => {
    vim("foo bar.ba|z").keys("i<S-Left>X<Esc>").is("foo bar.|Xbaz");
    vim("f|oo.bar baz").keys("i<S-Right>X<Esc>").is("foo|X.bar baz");
  });

  it("<C-Left> <C-Right> move by WORDs, as B and W; <M-…> as MacVim, the same", () => {
    vim("foo bar.ba|z").keys("i<C-Left>X<Esc>").is("foo |Xbar.baz");
    vim("foo bar.ba|z").keys("i<M-Left>X<Esc>").is("foo |Xbar.baz");
    vim("f|oo.bar baz").keys("i<C-Right>X<Esc>").is("foo.bar |Xbaz");
    vim("f|oo.bar baz").keys("i<M-Right>X<Esc>").is("foo.bar |Xbaz");
  });

  it("a word forward from the last word goes to the line end", () => {
    vim("foo b|ar").keys("i<S-Right>X<Esc>").is("foo bar|X");
  });
});

describe("i_<PageUp> i_<PageDown> i_<S-Up> i_<S-Down>", () => {
  const text = (at: number) =>
    Array.from(
      { length: 60 },
      (_, i) => (i === at ? "|" : "") + `l${String(i + 1)}`,
    ).join("\n");
  it("scroll a page and move the cursor with it, the insert going on", () => {
    for (const key of ["<PageDown>", "<S-Down>"]) {
      const v = vim(text(0)).keys(`i${key}`).isMode("insert");
      expect(v.cursors.cursors[0].head.lineNumber).toBeGreaterThan(1);
    }
    for (const key of ["<PageUp>", "<S-Up>"]) {
      const v = vim(text(59)).keys(`i${key}`).isMode("insert");
      expect(v.cursors.cursors[0].head.lineNumber).toBeLessThan(60);
    }
  });
});

describe("a cursor key starts a new insert, as in Vim", () => {
  it("closes the undo step", () => {
    vim("|x")
      .keys("ifoo<Left>bar<Esc>")
      .is("foba|rox")
      .keys("u")
      .is("fo|ox")
      .keys("u")
      .is("|x");
  });

  it(". repeats only what was typed after it", () => {
    vim("|x\ny").keys("ifoo<Left>bar<Esc>j0.").is("fobarox\nba|ry");
  });

  it(". after a cursor key with nothing typed since repeats what came before", () => {
    vim("|x\ny").keys("ifoo<Left><Esc>j0.").is("foox\nfo|oy");
  });

  it("drops the count", () => {
    vim("|x").keys("3ifoo<Left>bar<Esc>").is("foba|rox");
  });
});

describe("normal mode's shifted and CTRL cursor keys", () => {
  it("<S-Left> <S-Right> are b w; <C-Left> <C-Right> <M-Left> <M-Right> are B W", () => {
    vim("foo bar.ba|z").keys("<S-Left>").is("foo bar.|baz");
    vim("f|oo.bar baz").keys("<S-Right>").is("foo|.bar baz");
    vim("foo bar.ba|z").keys("<C-Left>").is("foo |bar.baz");
    vim("foo bar.ba|z").keys("<M-Left>").is("foo |bar.baz");
    vim("f|oo.bar baz").keys("<C-Right>").is("foo.bar |baz");
    vim("f|oo.bar baz").keys("<M-Right>").is("foo.bar |baz");
  });

  it("<C-Home> <C-End> are gg G", () => {
    vim("a\nb\n|c").keys("<C-Home>").is("|a\nb\nc");
    vim("|a\nb\nc").keys("<C-End>").is("a\nb\n|c");
  });

  it("in visual mode too", () => {
    vim("foo b|ar").keys("v<S-Left>d").is("foo |r");
  });
});
