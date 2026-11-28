/**
 * `gq` and `gw`. Ported from devhubVim's "gq / gw format with 'textwidth'"
 * (no formatter).
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("gq and gw", () => {
  it("gqq breaks a line at 'textwidth'", () => {
    vim("|aaa bbb ccc ddd eee", { options: { textwidth: 10 } })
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
    vim("|aa\nbb\n\ncc\ndd", { options: { textwidth: 20 } })
      .keys("gqip")
      .is("|aa bb\n\ncc\ndd");
    vim("|aa\nbb\n\ncc\ndd", { options: { textwidth: 20 } })
      .keys("gqG")
      .is("aa bb\n\n|cc dd");
  });

  it("keeps the indent and a comment leader", () => {
    vim("  |aaa bbb ccc", { options: { textwidth: 9 } })
      .keys("gqq")
      .is("  aaa bbb\n  |ccc");
    vim("// aaa bbb ccc\n// ddd|", { options: { textwidth: 12 } })
      .keys("gqip")
      .is("// aaa bbb\n|// ccc ddd");
    vim("|# a b c d", { options: { textwidth: 7 } })
      .keys("gqq")
      .is("# a b c\n|# d");
  });

  it("gq takes a count of lines", () => {
    vim("|a\nb\nc", { options: { textwidth: 20 } })
      .keys("gq2j")
      .is("|a b c");
  });

  it("gq repeats with .", () => {
    vim("|a\nb\n\nc\nd", { options: { textwidth: 20 } })
      .keys("gqipjj.")
      .is("a b\n\n|c d");
  });

  it("gw keeps the cursor on the same text", () => {
    vim("// aaa bbb ccc\n// dd|d", { options: { textwidth: 12 } })
      .keys("gwip")
      .is("// aaa bbb\n// ccc dd|d");
    vim("aaa bbb |ccc ddd eee", { options: { textwidth: 10 } })
      .keys("gww")
      .is("aaa bbb\n|ccc ddd\neee");
    vim("aaa bbb c|cc ddd eee", { options: { textwidth: 10 } })
      .keys("gwgw")
      .is("aaa bbb\nc|cc ddd\neee");
  });

  it("gqgq formats a line; a formatted line is left alone", () => {
    vim("|aaa bbb ccc", { options: { textwidth: 8 } })
      .keys("gqgq")
      .is("aaa bbb\n|ccc");
    const v = vim("|a b", { options: { textwidth: 20 } });
    const version = v.buffer.getVersionId();
    v.keys("gqq").is("|a b");
    expect(v.buffer.getVersionId()).toBe(version);
  });

  it("N cursors format each target; the cursors end on their last lines", () => {
    vim("|aaa bbb ccc\nx\n‖ddd eee fff", { options: { textwidth: 8 } })
      .keys("gqq")
      .is("aaa bbb\n|ccc\nx\nddd eee\n‖fff");
    vim("|aaa bbb ccc\nx\n‖ddd eee fff", { options: { textwidth: 8 } })
      .keys("gwgw")
      .is("|aaa bbb\nccc\nx\n‖ddd eee\nfff");
  });
});
