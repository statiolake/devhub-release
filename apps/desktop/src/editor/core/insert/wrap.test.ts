/**
 * Typing and the 'formatoptions' settings (`insert/wrap.ts`): auto-wrap at
 * `editor.text_width` (fo-t, fo-c, fo-l, fo-m), the comment leader on
 * `<CR>` (fo-r) and on `o` `O` (fo-o), with `.` and undo.
 */

import type { SettingValue } from "../../../model/settingLayers";
import { describe, expect, it } from "vitest";
import { fakeLanguages } from "../languageFeatures.testKit";
import { vim as harness } from "../vim.testKit";

const vim = (
  text: string,
  options: Readonly<Record<string, SettingValue>> = {},
  language = "plaintext",
) =>
  harness(text, {
    language: { languages: fakeLanguages },
    options: { "editor.language": language, ...options },
  });

const tw = (n: number, more: Readonly<Record<string, SettingValue>> = {}) => ({
  "editor.text_width": n,
  ...more,
});

describe("auto-wrap of text (fo-t)", () => {
  it("a character typed past the width breaks at the last blank, keeping the indent", () => {
    vim("|", tw(10)).keys("iaaa bbb ccc<Esc>").is("aaa bbb\ncc|c");
    vim("  |", tw(10)).keys("Aaaa bbb ccc<Esc>").is("  aaa bbb\n  cc|c");
    vim("|", tw(10))
      .keys("iaaa bbb ccc ddd eee fff<Esc>")
      .is("aaa bbb\nccc ddd\neee ff|f");
  });

  it("not with text width 0, nor with the setting off", () => {
    vim("|").keys("iaaa bbb ccc<Esc>").is("aaa bbb cc|c");
    vim("|", tw(10, { "editor.auto_wrap_text": false }))
      .keys("iaaa bbb ccc<Esc>")
      .is("aaa bbb cc|c");
  });

  it("a blank typed past the width does not break", () => {
    vim("|", tw(5)).keys("iaaaaa   <Esc>").is("aaaaa  | ");
  });

  it("repeats with . and is undone with the insert", () => {
    const v = vim("|x\ny", tw(10)).keys("Aaa bbb ccc<Esc>j.");
    v.is("xaa bbb\nccc\nyaa bbb\ncc|c");
    v.keys("u").is("xaa bbb\nccc\n|y");
    v.keys("u").is("|x\ny");
  });

  it("an IME commit wraps, between CJK characters with fo-m", () => {
    vim("|", tw(10, { "editor.break_at_multibyte": true }))
      .keys("i")
      .commit("あいうえおかきくけこさ")
      .keys("<Esc>")
      .is("あいうえお\nかきくけこ\n|さ");
    vim("|", tw(10))
      .keys("i")
      .commit("あいうえおかきくけこさ")
      .keys("<Esc>")
      .is("あいうえおかきくけこ|さ");
    // A full-width full stop typed at the width hangs; the next character breaks.
    vim("|", tw(10, { "editor.break_at_multibyte": true }))
      .keys("i")
      .commit("あいうえお")
      .commit("。")
      .keys("<Esc>")
      .is("あいうえお|。");
    vim("|", tw(10, { "editor.break_at_multibyte": true }))
      .keys("i")
      .commit("あいうえお")
      .commit("。")
      .commit("か")
      .keys("<Esc>")
      .is("あいうえお。\n|か");
  });

  it("a line already too long is wrapped, unless fo-l", () => {
    vim("aaaaaaaaaaaa bb|b", tw(10)).keys("Ax<Esc>").is("aaaaaaaaaaaa\nbbb|x");
    vim("aaaaaaaaaaaa bb|b", tw(10, { "editor.auto_wrap_long_lines": false }))
      .keys("Ax<Esc>")
      .is("aaaaaaaaaaaa bbb|x");
  });
});

describe("auto-wrap of comments (fo-c)", () => {
  it("the new line starts with the comment leader", () => {
    vim("|", tw(10), "rust")
      .keys("i// aaa bbb ccc<Esc>")
      .is("// aaa bbb\n// cc|c");
    vim("|", tw(10), "python")
      .keys("i# aaa bbb ccc<Esc>")
      .is("# aaa bbb\n# cc|c");
  });

  it("with fo-c off a comment wraps as text; with fo-t off text does not", () => {
    vim("|", tw(10, { "editor.auto_wrap_comments": false }), "rust")
      .keys("i// aaa bbb ccc<Esc>")
      .is("// aaa bbb\ncc|c");
    vim("|", tw(10, { "editor.auto_wrap_text": false }), "rust")
      .keys("i// aaa bbb ccc<Esc>")
      .is("// aaa bbb\n// cc|c");
    vim("|", tw(10, { "editor.auto_wrap_text": false }), "rust")
      .keys("iaaa bbb ccc<Esc>")
      .is("aaa bbb cc|c");
  });
});

describe("the comment leader on a new line (fo-r, fo-o)", () => {
  const r = { "editor.comment_leader_on_enter": true };
  const o = { "editor.comment_leader_on_open": true };

  it("<CR> continues a line comment with fo-r", () => {
    vim("  // abc|", r, "rust").keys("a<CR>x<Esc>").is("  // abc\n  // |x");
    vim("// abc|", {}, "rust").keys("a<CR>x<Esc>").is("// abc\n|x");
    vim("abc|", r, "rust").keys("a<CR>x<Esc>").is("abc\n|x");
    vim("/// doc|", r, "rust").keys("a<CR>x<Esc>").is("/// doc\n/// |x");
  });

  it("o and O continue a line comment with fo-o, and . repeats it", () => {
    vim("// |a", o, "rust").keys("ox<Esc>").is("// a\n// |x");
    vim("// |a", o, "rust").keys("Ox<Esc>").is("// |x\n// a");
    vim("// |a", {}, "rust").keys("ox<Esc>").is("// a\n|x");
    vim("# |a", o, "python").keys("ox<Esc>.").is("# a\n# x\n# |x");
    vim("// |a", o, "rust").keys("2Ox<Esc>").is("// x\n// |x\n// a");
  });

  it("<CR> past the width in a comment, then wrapping, keep one leader each", () => {
    vim("|", tw(10, r), "rust")
      .keys("i// aaa<CR>bbb ccc ddd<Esc>")
      .is("// aaa\n// bbb ccc\n// dd|d");
  });
});

describe("the settings", () => {
  it(":set completes the keys and :setbuffer sets one for the buffer", () => {
    const v = vim("|", {}, "rust");
    v.keys(":setbuffer editor.break_at_multibyte true<CR>");
    v.keys(":set editor.break_at_multibyte<CR>");
    expect(v.engine.message?.text).toMatch(
      /editor\.break_at_multibyte = true/u,
    );
    v.keys(":set editor.join_space_at_multibyte sometimes<CR>");
    expect(v.engine.message?.text).toMatch(
      /always.*unless_both.*unless_either/u,
    );
  });
});
