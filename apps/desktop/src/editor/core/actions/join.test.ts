/**
 * `J` and `gJ`. Ported from devhubVim's "o O A I x r J" (J) and "J and gJ
 * spacing rules".
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("J", () => {
  it("joins with one space and strips the leading blanks", () => {
    vim("|a\n   b\nc").keys("J").is("a| b\nc");
    vim("|a\nb\nc").keys("3J").is("a b| c");
    vim("|a\nb\nc").keys("2J").is("a| b\nc");
    vim("|a\nb").keys("J").is("a| b");
  });

  it("spacing rules", () => {
    vim("|a \nb").keys("J").is("a |b");
    vim("|a\n)b").keys("J").is("a|)b");
    vim("|a\n\nb").keys("3J").is("a| b");
    vim("|a\t\nb").keys("J").is("a\t|b");
    vim("|\nb").keys("J").is("|b");
    vim("|a\n   ").keys("J").is("|a");
  });

  it("'joinspaces'", () => {
    vim("|a.\nb", { options: { joinspaces: true } })
      .keys("J")
      .is("a.|  b");
    vim("|a. \nb", { options: { joinspaces: true } })
      .keys("J")
      .is("a. | b");
    vim("|a.\nb").keys("J").is("a.| b");
  });

  it("fails on the last line, and for a count of 2", () => {
    const last = vim("a\n|b").keys("J");
    last.is("a\n|b");
    expect(last.engine.lastFailed).toBe(true);
    const two = vim("a\n|b").keys("2J");
    expect(two.engine.lastFailed).toBe(true);
  });

  it("joins what is there for a larger count", () => {
    vim("|a\nb\nc").keys("9J").is("a b| c");
  });

  it("repeats with .", () => {
    vim("|a\nb\nc\nd").keys("J.").is("a b| c\nd");
  });

  it("N cursors each join their own lines", () => {
    vim("|a\nb\n‖c\nd").keys("J").is("a| b\nc‖ d");
    // lines two cursors would both join are joined once
    vim("|a\n|b\nc\nd").keys("J").is("a b| c\nd");
    // a cursor that cannot join stays; the command still succeeds
    const v = vim("|a\nb\n‖c").keys("J");
    v.is("a| b\n‖c");
    expect(v.engine.lastFailed).toBe(false);
  });
});

describe("gJ", () => {
  it("joins as the lines are", () => {
    vim("|a\n   b").keys("gJ").is("a|   b");
    vim("|a\nb\nc").keys("3gJ").is("ab|c");
    vim("|a \nb").keys("gJ").is("a |b");
  });

  it("N cursors", () => {
    vim("|a\nb\n‖c\nd").keys("gJ").is("a|b\nc‖d");
  });
});
