/**
 * `gc` and `gcc`, from the language's comment strings (the fake table of
 * `languageFeatures.testKit.ts`).
 */

import { describe, expect, it } from "vitest";
import { fakeLanguages } from "../languageFeatures.testKit";
import { vim as harness } from "../vim.testKit";
import type { Mode } from "../types";

const vim = (text: string, filetype = "rust", mode?: Mode) =>
  harness(text, {
    language: { languages: fakeLanguages },
    options: { "editor.language": filetype },
    mode,
  });

describe("gc", () => {
  it("gcc comments and uncomments the line, with a space", () => {
    vim("|a").keys("gcc").is("|// a");
    vim("|// a").keys("gcc").is("|a");
    vim("|//a").keys("gcc").is("|a");
    vim("  |a", "python").keys("gcc").is("  |# a");
    vim("  # |a", "python").keys("gcc").is("  |a");
  });

  it("a count and a motion take lines; one comments all or none", () => {
    vim("|a\nb\nc").keys("2gcc").is("|// a\n// b\nc");
    vim("|a\nb\nc").keys("gcj").is("|// a\n// b\nc");
    vim("|// a\nb").keys("gcj").is("|// // a\n// b");
    vim("|// a\n// b").keys("gcj").is("|a\nb");
  });

  it("comments at the smallest indent and leaves blank lines", () => {
    vim("|    a\n\n  b").keys("gcG").is("|  //   a\n\n  // b");
    vim("|  // a\n\n  // b").keys("gcG").is("|  a\n\n  b");
    vim("|\n\n").keys("gcG").is("|\n\n");
  });

  it("uncommenting a line that is only the comment empties it", () => {
    vim("|  //\n// a").keys("gcj").is("|\na");
  });

  it("a language with only a block comment wraps each line", () => {
    vim("|a\nb", "css").keys("gcj").is("|/* a */\n/* b */");
    vim("|/* a */\n/*b*/", "css").keys("gcj").is("|a\nb");
    // Blanks are spaces and tabs: text after the closer is no part of it.
    vim("|/* a */ \t", "css").keys("gcc").is("|a");
    vim("|/* a */\u3000", "css").keys("gcc").is("|/* /* a */\u3000 */");
    vim("  |<p>", "markdown").keys("gcc").is("  |<!-- <p> -->");
  });

  it("a line comment wins over a block one", () => {
    vim("|a /* b */", "typescript").keys("gcc").is("|// a /* b */");
  });

  it("no comment string is an error", () => {
    const v = vim("|a", "plaintext").keys("gcc");
    v.is("|a");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.text).toMatch(/plaintext/u);
  });

  it("visual gc toggles the selected lines", () => {
    vim("[|a\nb]\nc", "rust", "visualLine").keys("gc").is("|// a\n// b\nc");
    vim("a[b\nc|d]\ne", "rust", "visual").keys("gc").is("|// ab\n// cd\ne");
  });

  it("works at every cursor, a shared line once", () => {
    vim("|a\nb\n|c").keys("gcc").is("|// a\nb\n|// c");
    vim("|a\n|b").keys("gcc").is("|// a\n|// b");
  });

  it("repeats with `.`, as one undo step", () => {
    const v = vim("|a\nb\nc").keys("gccj.");
    v.is("// a\n|// b\nc");
    v.keys("u").is("// a\n|b\nc");
  });
});
