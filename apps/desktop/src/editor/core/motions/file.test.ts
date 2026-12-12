import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("G gg {N}G", () => {
  it("go to the last, first and Nth line", () => {
    vim("a\nb\n|c").keys("gg").is("|a\nb\nc");
    vim("|a\nb\nc").keys("G").is("a\nb\n|c");
    vim("|a\nb\nc").keys("2G").is("a\n|b\nc");
    vim("|a\nb\nc").keys("2gg").is("a\n|b\nc");
  });

  it("take a count past the end as the last line", () => {
    vim("|a\nb\nc").keys("9G").is("a\nb\n|c");
    vim("|a\nb\nc").keys("9gg").is("a\nb\n|c");
  });

  it("keep the column with 'startofline' off, as j does", () => {
    vim("ab|cd\nefgh").keys("G").is("abcd\nef|gh");
    vim("abcd\nef|gh").keys("gg").is("ab|cd\nefgh");
    vim("abcd\nef|gh\nx").keys("G").is("abcd\nefgh\n|x");
    vim("ab|cd\nefgh").keys("2G").is("abcd\nef|gh");
  });

  it("go to the first non-blank with 'startofline' on", () => {
    vim("ab|cd\n  efgh", { options: { "editor.start_of_line": true } })
      .keys("G")
      .is("abcd\n  |efgh");
    vim("ab|cd\n  efgh", { options: { "editor.start_of_line": true } })
      .keys("G")
      .is("abcd\n  |efgh");
    vim("  ab\n|x", { options: { "editor.start_of_line": true } })
      .keys("gg")
      .is("  |ab\nx");
  });

  it("are linewise for operators", () => {
    vim("a\n|b\nc").keys("dG").is("|a");
    vim("a\nb\n|c").keys("dgg").is("|");
    vim("a\n|b\nc\nd").keys("d3G").is("a\n|d");
  });

  it("collapse the cursors to the primary's", () => {
    vim("a|\nb|\n‖c").keys("gg").is("‖a\nb\nc");
    vim("a|\nb‖\nc|").keys("G").is("a\nb\n‖c");
    vim("a|\nb‖\nc|").keys("1G").is("‖a\nb\nc");
  });
});

describe("+ - _ <CR>", () => {
  it("go to the first non-blank of another line", () => {
    vim("a|b\n  c").keys("+").is("ab\n  |c");
    vim("a|b\n  c").keys("<CR>").is("ab\n  |c");
    vim("  a\n|b").keys("-").is("  |a\nb");
    vim("a\n|b\n  c\nd").keys("2+").is("a\nb\n  c\n|d");
    vim("a\nb\n  c\n|d").keys("3-").is("|a\nb\n  c\nd");
  });

  it("_ stays in the line, or goes count-1 lines down", () => {
    vim("a\n|  b").keys("_").is("a\n  |b");
    vim("|a\n  b").keys("2_").is("a\n  |b");
    vim("|a\nb\n  c").keys("3_").is("a\nb\n  |c");
  });

  it("go to the last character of a blank line", () => {
    vim("|a\n   ").keys("+").is("a\n  | ");
  });

  it("fail on the edge line, and a count past the end goes as far as there is", () => {
    const down = vim("a\n|b").keys("+");
    down.is("a\n|b");
    expect(down.engine.lastFailed).toBe(true);
    const up = vim("|a\nb").keys("-");
    up.is("|a\nb");
    expect(up.engine.lastFailed).toBe(true);
    expect(vim("a\n|b").keys("2_").engine.lastFailed).toBe(true);
    const far = vim("|a\n b").keys("3_");
    far.is("a\n |b");
    expect(far.engine.lastFailed).toBe(false);
    vim("|a\nb").keys("9+").is("a\n|b");
    vim("a\n|b").keys("9<CR>").is("a\n|b");
    vim("a\n |b").keys("9-").is("|a\n b");
    vim("|a\nb\nc").keys("d9+").is("|");
  });

  it("N cursors: each goes as far as it can", () => {
    vim("|a\n|b\nc\nd").keys("2+").is("a\nb\n|c\n|d");
    vim("a\n|b\nc\n|d").keys("2+").is("a\nb\nc\n|d");
  });

  it("are linewise for operators", () => {
    vim("|a\nb\nc").keys("d+").is("|c");
    vim("a\n|b\nc").keys("d-").is("|c");
    vim("|a\nb\nc").keys("d2_").is("|c");
    vim("|a\nb\nc").keys("d<CR>").is("|c");
  });

  it("move every cursor", () => {
    vim("|a\n  b\n|c\n  d").keys("+").is("a\n  |b\nc\n  |d");
    vim("a\n  |b\nc\n  |d").keys("-").is("|a\n  b\n|c\n  d");
    vim("|a\n  b\n|c\n  d").keys("_").is("|a\n  b\n|c\n  d");
  });

  it("move the cursors that can when another cannot", () => {
    const x = vim("|a\n|b").keys("+");
    x.is("a\n|b");
    expect(x.engine.lastFailed).toBe(false); // the cursor that can move does
  });
});
