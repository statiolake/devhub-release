/**
 * `0 ^ $ g_ | gM`. Ported from devhubVim's `vimEngine.test.ts` ("line
 * motions", "| g_ gM and the line motions"), with counts, operators, wide
 * characters and N cursors added.
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("0 ^ $", () => {
  it("go to the start, the first non-blank and the end of the line", () => {
    vim("  ab|c").keys("0").is("|  abc");
    vim("|  abc").keys("^").is("  |abc");
    vim("|  abc").keys("$").is("  ab|c");
    vim("  ab|c").keys("<Home>").is("|  abc");
    vim("|  abc").keys("<End>").is("  ab|c");
    vim("a|bc\n  d").keys("j^").is("abc\n  |d");
  });

  it("^ on a line of blanks goes to its last character; on an empty line stays", () => {
    vim("|a\n \t \nb").keys("j^").is("a\n \t| \nb");
    vim("a\n|\nb").keys("^").is("a\n|\nb");
    vim("|\tab").keys("^").is("\t|ab");
  });

  it("$ takes a count of lines and fails past the last", () => {
    vim("|ab\ncde\nf").keys("2$").is("ab\ncd|e\nf");
    vim("|ab\ncde\nf").keys("9$").is("ab\ncde\n|f");
    expect(vim("ab\n|c").keys("2$").engine.lastFailed).toBe(true);
    expect(vim("ab\n|c").keys("$").engine.lastFailed).toBe(false);
    vim("|").keys("$").is("|");
  });

  it("$ ends on the last grapheme", () => {
    vim("|a👍🏽").keys("$").is("a|👍🏽");
  });

  it("$ in visual mode takes the line break", () => {
    const v = vim("[a]bc\nde").keys("$");
    expect(v.cursors.cursors[0].head).toEqual({ lineNumber: 1, column: 4 });
    expect(v.cursors.cursors[0].wantX).toBe("eol");
  });

  it("work with operators", () => {
    vim("a|bc\nd").keys("d$").is("|a\nd");
    vim("a|bc\nd\nef").keys("d2$").is("|a\nef");
    vim("ab|c\nd").keys("d0").is("|c\nd");
    vim("  a|bc").keys("d^").is("  |bc");
    vim("  |abc").keys("d0").is("|abc");
    vim("a\n|\nb").keys("d$").is("a\n|\nb");
    vim("a\n|\nb").keys("dg_").is("a\n|\nb");
  });
});

describe("g_", () => {
  it("goes to the last non-blank", () => {
    vim("|abc  ").keys("g_").is("ab|c  ");
    vim("|ab\ncd  ").keys("2g_").is("ab\nc|d  ");
    vim("|a \t").keys("g_").is("|a \t");
    vim("a\n| \t\nb").keys("g_").is("a\n| \t\nb");
    vim("|a👍🏽 ").keys("g_").is("a|👍🏽 ");
  });

  it("fails past the last line, and takes the last non-blank in the range after d", () => {
    expect(vim("a\n|b").keys("2g_").engine.lastFailed).toBe(true);
    vim("|abc  ").keys("dg_").is("|  ");
    vim("|a\nb  \nc").keys("d2g_").is("|  \nc");
  });
});

describe("| and gM", () => {
  it("| goes to a screen column", () => {
    vim("|abcdef").keys("4|").is("abc|def");
    vim("abc|def").keys("|").is("|abcdef");
    vim("|abc").keys("9|").is("ab|c");
    vim("|a\tb", { options: { "editor.tab_width": 4 } })
      .keys("3|")
      .is("a|\tb");
    vim("|a\tb", { options: { "editor.tab_width": 4 } })
      .keys("5|")
      .is("a\t|b");
    vim("|日本語").keys("3|").is("日|本語");
    vim("|日本語").keys("4|").is("日|本語");
    vim("|abcdef").keys("d4|").is("|def");
  });

  it("gM goes to the middle of the text of the line", () => {
    vim("|abcdefgh").keys("gM").is("abcd|efgh");
    vim("|abcdefg").keys("gM").is("abc|defg");
    vim("|abcdefgh").keys("25gM").is("ab|cdefgh");
    vim("|abcdefgh").keys("100gM").is("abcdefg|h");
    vim("|abcdefgh").keys("0gM").is("abcd|efgh");
    vim("|日本語ab").keys("gM").is("日本|語ab");
    vim("|\tab", { options: { "editor.tab_width": 2 } })
      .keys("gM")
      .is("\t|ab");
    vim("|\tab", { options: { "editor.tab_width": 4 } })
      .keys("gM")
      .is("|\tab");
    vim("|").keys("gM").is("|");
    vim("|abcdefgh").keys("dgM").is("|efgh");
  });

  it("go to the same column at every cursor", () => {
    vim("|abcdef\n|xy\n‖12345678").keys("4|").is("abc|def\nx|y\n123‖45678");
    vim("|abcdef\n|xy\n‖12345678").keys("gM").is("abc|def\nx|y\n1234‖5678");
    vim("a|b\nc|d").keys("$").is("a|b\nc|d");
    vim("|ab\n|\n‖cde").keys("$").is("a|b\n|\ncd‖e");
    vim("|ab\n|\n‖cde").keys("^").is("|ab\n|\n‖cde");
    vim("ab|c\nde|f\n‖ghi").keys("0").is("|abc\n|def\n‖ghi");
    vim("|a  \n|b ").keys("g_").is("|a  \n|b ");
  });
});

describe("curswant after line motions", () => {
  it("$ keeps the line end, 0 and | set a column", () => {
    vim("a|b\nlonger").keys("$j").is("ab\nlonge|r");
    vim("a|bc\nlonger").keys("0j").is("abc\n|longer");
    vim("|abcdef\nlonger").keys("4|j").is("abcdef\nlon|ger");
    // the column typed, past the line's end too
    vim("|ab\nlonger").keys("5|j").is("ab\nlong|er");
    vim("|ab\nlonger").keys("5|jk").is("a|b\nlonger");
    vim("|ab\n|abc\nlonger\nlonger")
      .keys("5|j")
      .is("ab\nab|c\nlong|er\nlonger");
  });

  it("| keeps the column in cells over wide characters", () => {
    vim("|ab\n日本語").keys("3|j").is("ab\n日|本語");
  });
});
