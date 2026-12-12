/**
 * `gc` and `gcc`, from the language's comment strings (the fake table of
 * `testing/languageFeatures.ts`).
 */

import { describe, expect, it } from "vitest";
import { defineMotion } from "../registry";
import { fakeLanguages } from "../testing/languageFeatures";
import { vim as harness } from "../testing/vim";
import type { Mode, Pos } from "../types";

const down = defineMotion({
  id: "down",
  keys: ["j"],
  type: "linewise",
  wantX: "keep",
  run(ctx, cursor, count): Pos | undefined {
    const lineNumber = cursor.head.lineNumber + count;
    if (lineNumber > ctx.buffer.getLineCount()) return undefined;
    return { lineNumber, column: 1 };
  },
});

const vim = (text: string, filetype = "rust", mode?: Mode) =>
  harness(text, {
    entries: [down],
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
