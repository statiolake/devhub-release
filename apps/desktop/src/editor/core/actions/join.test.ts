/**
 * `J` and `gJ`. Ported from devhubVim's "o O A I x r J" (J) and "J and gJ
 * spacing rules".
 */

import { describe, expect, it } from "vitest";
import type { OptionValue } from "../context";
import { fakeLanguages } from "../testing/languageFeatures";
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
    vim("|a.\nb", { options: { "editor.join_spaces": true } })
      .keys("J")
      .is("a.|  b");
    vim("|a. \nb", { options: { "editor.join_spaces": true } })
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

describe("J and 'formatoptions'", () => {
  const rust = (text: string, options: Record<string, OptionValue> = {}) =>
    vim(text, {
      language: { languages: fakeLanguages },
      options: { "editor.language": "rust", ...options },
    });

  it("drops the leader of a comment joined to a comment (fo-j)", () => {
    rust("|// a\n// b").keys("J").is("// a| b");
    rust("|int i;   // the index\n         // in the list")
      .keys("J")
      .is("int i;   // the index| in the list");
    rust("|a\n// b").keys("J").is("a| // b");
    rust("|// a\n  // b").keys("gJ").is("// a| b");
    rust("|// a\n// b", { "editor.join_removes_comment_leader": false })
      .keys("J")
      .is("// a| // b");
    rust("|// a\n// b\n// c").keys("3J").is("// a b| c");
  });

  it("repeats with . and undoes", () => {
    const v = rust("|// a\n// b\n// c\n// d").keys("J");
    v.is("// a| b\n// c\n// d");
    v.keys("j.").is("// a b\n// c| d");
    v.keys("u").is("// a b\n// |c\n// d");
  });

  it("no space where multibyte characters meet (fo-M, fo-B)", () => {
    const M = { "editor.join_space_at_multibyte": "unless_either" };
    const B = { "editor.join_space_at_multibyte": "unless_both" };
    vim("|日本語の\nテキスト").keys("J").is("日本語の| テキスト");
    vim("|日本語の\nテキスト", { options: M })
      .keys("J")
      .is("日本語の|テキスト");
    vim("|日本語の\nテキスト", { options: B })
      .keys("J")
      .is("日本語の|テキスト");
    vim("|DevHub\n  の設定", { options: M }).keys("J").is("DevHub|の設定");
    vim("|DevHub\n  の設定", { options: B }).keys("J").is("DevHub| の設定");
    vim("|文。\nNext", { options: B }).keys("J").is("文。|Next");
    vim("|𠮷\n𠮷", { options: M }).keys("J").is("𠮷|𠮷");
  });

  it(":join follows the same rules", () => {
    rust("|// a\n// b").keys(":join<CR>").is("|// a b");
    vim("|日本語の\nテキスト", {
      options: { "editor.join_space_at_multibyte": "unless_either" },
    })
      .keys(":join<CR>")
      .is("|日本語のテキスト");
  });
});
