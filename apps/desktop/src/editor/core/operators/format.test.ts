/** `gq` and `gw` with 'textwidth', with no formatter. */

import { describe, expect, it } from "vitest";
import { vimWithVimKeys as vim } from "../vimKeys.testKit";

describe("gq and gw", () => {
  it("only spaces and tabs make a line blank: a full-width space is text", () => {
    vim("|aa\n\u3000\nbb", { options: { "editor.text_width": 20 } })
      .keys("gqG")
      .is("|aa \u3000 bb");
  });

  it("gqq breaks a line at 'textwidth'", () => {
    vim("|aaa bbb ccc ddd eee", { options: { "editor.text_width": 10 } })
      .keys("gqq")
      .is("aaa bbb\nccc ddd\n|eee");
  });

  it("'textwidth' 0 is 79", () => {
    const long = Array.from({ length: 30 }, () => "word").join(" ");
    const v = vim(`|${long}`).keys("gqq");
    const lines = v.buffer.getValue().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0].length).toBeLessThanOrEqual(79);
    expect(lines[0].length + lines[1].length + 1).toBe(long.length);
  });

  it("joins the lines of a paragraph and keeps the blank lines", () => {
    vim("|aa\nbb\n\ncc\ndd", { options: { "editor.text_width": 20 } })
      .keys("gqip")
      .is("|aa bb\n\ncc\ndd");
    vim("|aa\nbb\n\ncc\ndd", { options: { "editor.text_width": 20 } })
      .keys("gqG")
      .is("aa bb\n\n|cc dd");
  });

  it("keeps the indent and a comment leader", () => {
    vim("  |aaa bbb ccc", { options: { "editor.text_width": 9 } })
      .keys("gqq")
      .is("  aaa bbb\n  |ccc");
    vim("// aaa bbb ccc\n// ddd|", { options: { "editor.text_width": 12 } })
      .keys("gqip")
      .is("// aaa bbb\n|// ccc ddd");
    vim("|# a b c d", { options: { "editor.text_width": 7 } })
      .keys("gqq")
      .is("# a b c\n|# d");
  });

  it("gq takes a count of lines", () => {
    vim("|a\nb\nc", { options: { "editor.text_width": 20 } })
      .keys("gq2j")
      .is("|a b c");
  });

  it("cursors on the same lines format them once, gw each cursor on its text", () => {
    const options = { "editor.text_width": 20 };
    vim("a‖a\nb|b\n\nc|c\ndd", { options })
      .keys("gwip")
      .is("a‖a b|b\n\nc|c dd");
    vim("a‖a b|b\ncc", { options }).keys("gqip").is("|aa bb cc");
  });

  it("gq repeats with .", () => {
    vim("|a\nb\n\nc\nd", { options: { "editor.text_width": 20 } })
      .keys("gqipjj.")
      .is("a b\n\n|c d");
  });

  it("gw keeps the cursor on the same text", () => {
    vim("// aaa bbb ccc\n// dd|d", { options: { "editor.text_width": 12 } })
      .keys("gwip")
      .is("// aaa bbb\n// ccc dd|d");
    vim("aaa bbb |ccc ddd eee", { options: { "editor.text_width": 10 } })
      .keys("gww")
      .is("aaa bbb\n|ccc ddd\neee");
    vim("aaa bbb c|cc ddd eee", { options: { "editor.text_width": 10 } })
      .keys("gwgw")
      .is("aaa bbb\nc|cc ddd\neee");
  });

  it("gqgq formats a line; a formatted line is left alone", () => {
    vim("|aaa bbb ccc", { options: { "editor.text_width": 8 } })
      .keys("gqgq")
      .is("aaa bbb\n|ccc");
    const v = vim("|a b", { options: { "editor.text_width": 20 } });
    const version = v.buffer.getVersionId();
    v.keys("gqq").is("|a b");
    expect(v.buffer.getVersionId()).toBe(version);
  });

  it("N cursors format each target; the cursors end on their last lines", () => {
    vim("|aaa bbb ccc\nx\n‖ddd eee fff", {
      options: { "editor.text_width": 8 },
    })
      .keys("gqq")
      .is("aaa bbb\n|ccc\nx\nddd eee\n‖fff");
    vim("|aaa bbb ccc\nx\n‖ddd eee fff", {
      options: { "editor.text_width": 8 },
    })
      .keys("gwgw")
      .is("|aaa bbb\nccc\nx\n‖ddd eee\nfff");
  });
});

describe("gq and 'formatoptions'", () => {
  it("Japanese: joined without spaces (fo-M), broken between characters (fo-m)", () => {
    vim("|日本語の文章を\nここで折り返す。次の文。", {
      options: {
        "editor.text_width": 10,
        "editor.join_space_at_multibyte": "unless_either",
        "editor.break_at_multibyte": true,
      },
    })
      .keys("gqip")
      .is("日本語の文\n章をここで\n折り返す。\n|次の文。");
    // Without fo-m a line of CJK has nowhere to break.
    vim("|日本語の文章をここで折り返す。", {
      options: { "editor.text_width": 10 },
    })
      .keys("gqq")
      .is("|日本語の文章をここで折り返す。");
  });

  it("without fo-q a comment leader is text", () => {
    vim("|# a\n# b", {
      options: { "editor.text_width": 20, "editor.format_comments": false },
    })
      .keys("gqip")
      .is("|# a # b");
  });

  it("numbered lists (fo-n)", () => {
    vim("|1. aaa bbb ccc\n2. ddd", {
      options: {
        "editor.text_width": 10,
        "editor.format_numbered_lists": true,
      },
    })
      .keys("gqip")
      .is("1. aaa bbb\n   ccc\n|2. ddd");
  });
});

it("gw back from the line after the lines it formats", () => {
  vim("a b\nc d\n|\nx").keys("gw{").is("a b c d\n|\nx");
});
