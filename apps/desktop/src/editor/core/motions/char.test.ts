/**
 * `h j k l <BS> <Space>` and the arrows. Ported from devhubVim's
 * `vimEngine.test.ts` ("h j k l and counts"), with 'whichwrap', curswant as
 * a pixel x and N cursors added.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("h j k l and counts", () => {
  it("moves by characters and lines", () => {
    vim("a|bc\ndef").keys("l").is("ab|c\ndef");
    vim("a|bc\ndef").keys("5l").is("ab|c\ndef");
    vim("ab|c\ndef").keys("j").is("abc\nde|f");
    vim("a|bc").keys("h").is("|abc");
    vim("a|bc\ndef").keys("<Down>").is("abc\nd|ef");
    vim("|abcdef").keys("10l").is("abcde|f");
    vim("abc\nd|ef").keys("k").is("a|bc\ndef");
    vim("abc\nd|ef").keys("<Up>").is("a|bc\ndef");
    vim("ab|cd").keys("<Left>").is("a|bcd");
    vim("a|bcd").keys("2<Right>").is("abc|d");
  });

  it("goes by graphemes", () => {
    vim("|a👍🏽b").keys("l").is("a|👍🏽b");
    vim("a|👍🏽b").keys("l").is("a👍🏽|b");
    vim("a👍🏽|b").keys("h").is("a|👍🏽b");
  });

  it("fails where it cannot move at all, not where a count runs out", () => {
    expect(vim("|abc").keys("h").engine.lastFailed).toBe(true);
    expect(vim("ab|c").keys("l").engine.lastFailed).toBe(true);
    expect(vim("|").keys("l").engine.lastFailed).toBe(true);
    expect(vim("a|bc").keys("5h").engine.lastFailed).toBe(false);
    expect(vim("a|bc").keys("5l").engine.lastFailed).toBe(false);
  });

  it("l after an operator reaches the line end, on a character", () => {
    vim("ab|c").keys("dl").is("a|b");
    vim("|abc").keys("d5l").is("|");
    vim("a|bc").keys("dh").is("|bc");
    vim("a|bc").keys("dl").is("a|c");
    expect(vim("|abc").keys("dh").engine.lastFailed).toBe(true);
  });

  it("l in visual mode may go onto the line end", () => {
    const v = vim("a[b]\ncd").keys("l");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 1, column: 3 });
    v.keys("l");
    expect(v.engine.lastFailed).toBe(true);
    vim("a[b]\ncd").keys("lh").is("a[b]\ncd");
  });

  it("works at every cursor; a cursor that cannot move stays", () => {
    vim("|abc\n|def\n‖gh").keys("l").is("a|bc\nd|ef\ng‖h");
    vim("a|bc\nd|ef").keys("2l").is("ab|c\nde|f");
    const v = vim("|ab\na|b").keys("h");
    v.is("|ab\n|ab");
    expect(v.engine.lastFailed).toBe(false);
  });
});

describe("j and k keep curswant", () => {
  it("through short lines", () => {
    vim("abc|def\nx\nabcdef").keys("j").is("abcdef\n|x\nabcdef");
    vim("abc|def\nx\nabcdef").keys("jj").is("abcdef\nx\nabc|def");
    vim("abcdef\nx\nabc|def").keys("kk").is("abc|def\nx\nabcdef");
    vim("|abcdef\nx\nabcdef").keys("4ljj").is("abcdef\nx\nabcd|ef");
    vim("|abcdef\nx\nabcdef").keys("4lj").is("abcdef\n|x\nabcdef");
  });

  it("is reset by a horizontal motion", () => {
    vim("abc|def\nxy\nabcdef").keys("jhj").is("abcdef\nxy\n|abcdef");
    vim("abc|def\nxy\nabcdef").keys("jj").is("abcdef\nxy\nabc|def");
  });

  it("measures x in cells: wide characters and tabs", () => {
    vim("ab|cd\n日本語").keys("j").is("abcd\n日|本語");
    vim("日|本語\nabcd").keys("j").is("日本語\nab|cd");
    vim("日本|語\nabcdef").keys("j").is("日本語\nabcd|ef");
    vim("|\tx\nabcdefghij", { options: { "editor.tab_width": 8 } })
      .keys("lj")
      .is("\tx\nabcdefgh|ij");
  });

  it("goes to the first screen row of a wrapped line", () => {
    vim("abcdef\nx|yzuvw", { view: { wrap: 3 } })
      .keys("k")
      .is("a|bcdef\nxyzuvw");
    vim("a|bc\nabcdef", { view: { wrap: 3 } })
      .keys("j")
      .is("abc\na|bcdef");
  });

  it("follows $ to every line end", () => {
    vim("a|b\nlonger\nx").keys("$jj").is("ab\nlonger\n|x");
    vim("a|b\nlonger\nxyz").keys("$j").is("ab\nlonge|r\nxyz");
    vim("a|b\nlonger\nxyz").keys("$jk").is("a|b\nlonger\nxyz");
  });

  it("moves as far as there are lines, and fails on the edge line", () => {
    vim("|a\nb\nc").keys("9j").is("a\nb\n|c");
    vim("a\nb\n|c").keys("9k").is("|a\nb\nc");
    expect(vim("a\n|b").keys("j").engine.lastFailed).toBe(true);
    expect(vim("|a\nb").keys("k").engine.lastFailed).toBe(true);
    expect(vim("|a\nb\nc").keys("9j").engine.lastFailed).toBe(false);
  });

  it("is linewise after an operator", () => {
    vim("a\nb|c\nd\ne").keys("dj").is("a\n|e");
    vim("a\nb\nc|d\ne").keys("dk").is("a\n|e");
    vim("a\nb|c\nd\ne").keys("d2j").is("|a");
    const v = vim("a\n|b").keys("dj");
    v.is("a\n|b");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("works at every cursor", () => {
    vim("a|b\nxy\nc|d\nefg").keys("j").is("ab\nx|y\ncd\ne|fg");
    vim("a|bc\nxyz\n|k").keys("j").is("abc\nx|yz\n|k");
    vim("|abc\nde\n|fgh").keys("k").is("|abc\n|de\nfgh");
  });

  it("selects lines in visual mode", () => {
    vim("a[b]c\ndef\ngh").keys("jd").is("a|f\ngh");
  });
});

describe("<BS> and <Space>, 'whichwrap'", () => {
  it("wrap by default", () => {
    vim("abc\n|def").keys("<BS>").is("ab|c\ndef");
    vim("ab|c\ndef").keys("<Space>").is("abc\n|def");
    vim("ab|c\ndef").keys("2<Space>").is("abc\nd|ef");
    vim("abc\nd|ef").keys("3<BS>").is("a|bc\ndef");
    vim("|a\n\nb").keys("<Space>").is("a\n|\nb");
    vim("a\n|\nb").keys("<Space>").is("a\n\n|b");
    vim("a\n|\nb").keys("<BS>").is("|a\n\nb");
  });

  it("move within the line as h and l", () => {
    vim("a|bc").keys("<BS>").is("|abc");
    vim("a|bc").keys("<Space>").is("ab|c");
  });

  it("fail at the file's edges", () => {
    expect(vim("|abc").keys("<BS>").engine.lastFailed).toBe(true);
    expect(vim("ab|c").keys("<Space>").engine.lastFailed).toBe(true);
  });

  it("h, l and the arrows do not wrap until 'whichwrap' says so", () => {
    expect(vim("abc\n|def").keys("h").engine.lastFailed).toBe(true);
    expect(vim("ab|c\ndef").keys("l").engine.lastFailed).toBe(true);
    expect(vim("abc\n|def").keys("<Left>").engine.lastFailed).toBe(true);
    expect(vim("ab|c\ndef").keys("<Right>").engine.lastFailed).toBe(true);
    const all = { options: { "editor.which_wrap": "b,s,h,l,<,>" } };
    vim("abc\n|def", all).keys("h").is("ab|c\ndef");
    vim("ab|c\ndef", all).keys("l").is("abc\n|def");
    vim("abc\n|def", all).keys("<Left>").is("ab|c\ndef");
    vim("ab|c\ndef", all).keys("<Right>").is("abc\n|def");
    vim("abc\n|def", { options: { "editor.which_wrap": "<" } })
      .keys("<Left>")
      .is("ab|c\ndef");
  });

  it("do not wrap with an empty 'whichwrap'", () => {
    const off = { options: { "editor.which_wrap": "" } };
    expect(vim("abc\n|def", off).keys("<BS>").engine.lastFailed).toBe(true);
    expect(vim("ab|c\ndef", off).keys("<Space>").engine.lastFailed).toBe(true);
  });

  it("is an option that refuses unknown flags", () => {
    const v = vim("|abc");
    expect(v.option("editor.which_wrap")).toBe("b,s");
    expect(
      v.services?.options.set("editor.which_wrap", "b,x", "global", v.buffer),
    ).toContain("E474");
    expect(
      v.services?.options.set("editor.which_wrap", "b", "global", v.buffer),
    ).toBeUndefined();
    expect(v.option("editor.which_wrap")).toBe("b");
  });

  it("count the line break after an operator", () => {
    vim("ab|c\ndef").keys("d<Space>").is("a|b\ndef");
    vim("ab|c\ndef").keys("d2<Space>").is("a|b\ndef");
    vim("a|bc\ndef").keys("d2<Space>").is("|a\ndef");
  });

  it("d<BS> and c<BS> at a line start join with the line above", () => {
    // Vim exempts this end from :help exclusive-linewise
    vim("abc\n|def").keys("d<BS>").is("abc|def");
    vim("abc\n|def").keys("2d<BS>").is("ab|def");
    vim("\n|def").keys("d<BS>").is("|def");
    vim("abc\n|  def").keys("d<BS>").is("abc|  def");
    vim("abc\n|def").keys("c<BS>X<Esc>").is("abc|Xdef");
  });

  it("N cursors: d<BS> joins each line with the one above", () => {
    vim("ab\n|cd\nef\n|gh").keys("d<BS>").is("ab|cd\nef|gh");
  });

  it("extend a selection over line ends in visual mode", () => {
    const v = vim("ab[c]\ndef").keys("<Space>");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 1, column: 4 });
    v.keys("<Space>");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 2, column: 1 });
  });

  it("work at every cursor", () => {
    vim("ab|c\nde|f\nghi").keys("<Space>").is("abc\n|def\n|ghi");
    vim("abc\n|def\n|ghi").keys("<BS>").is("ab|c\nde|f\nghi");
  });
});

describe("j and k over a closed fold", () => {
  const folded = (text: string) => {
    const v = vim(text);
    v.view.folding.setCollapsed([2], true);
    return v;
  };

  it("stop on its first line, and the next step leaves it", () => {
    const v = folded("|x\na\n b\n c\nd");
    v.keys("j").is("x\n|a\n b\n c\nd");
    v.keys("j").is("x\na\n b\n c\n|d");
    v.keys("k").is("x\n|a\n b\n c\nd");
    v.keys("k").is("|x\na\n b\n c\nd");
    folded("|x\na\n b\n c\nd").keys("2j").is("x\na\n b\n c\n|d");
    folded("x\na\n b\n c\n|d").keys("9k").is("|x\na\n b\n c\nd");
  });

  it("an open fold is lines as any", () => {
    vim("|x\na\n b\n c\nd").keys("jj").is("x\na\n| b\n c\nd");
  });

  it("after an operator j takes the whole fold", () => {
    folded("|x\na\n b\n c\nd").keys("dj").is("|d");
    folded("x\n|a\n b\n c\nd").keys("dj").is("|x");
  });

  it("N cursors", () => {
    folded("|x\na\n b\n c\nd\n|e").keys("k").is("‖x\na\n b\n c\n|d\ne");
    folded("|x\na\n b\n c\n|d").keys("j").is("x\n‖a\n b\n c\n|d");
  });
});
