/** `>` `<` and `=`. The motions are stand-ins under their exact ids. */

import { describe, expect, it } from "vitest";
import { defineMotion } from "../registry";
import { vim as harness } from "../vim.testKit";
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
const vim = (
  text: string,
  options: Record<string, number | boolean> = {},
  mode?: Mode,
) => harness(text, { entries: [down], options, mode });

describe("editor.start_of_line", () => {
  it("leaves the cursor at the first non-blank after > < and =", () => {
    const on = { "editor.start_of_line": true };
    vim("a|bc", on).keys(">>").is("    |abc");
    vim("        ab|c", on).keys("<lt><lt>").is("    |abc");
    vim("  x\nab|c", on).keys("==").is("  x\n  |abc");
  });
});

describe("> and <", () => {
  it("shifts by editor.indent_width, the text moving under the cursor", () => {
    vim("|a\nb", { "editor.insert_spaces": false }).keys(">>").is("|\ta\nb");
    vim("|a\nb", { "editor.insert_spaces": false }).keys(">j").is("|\ta\n\tb");
    vim("\t|a", { "editor.insert_spaces": false }).keys("<lt><lt>").is("|a");
    vim("    |a").keys("<lt><lt>").is("|a");
    vim("|a").keys(">>").is("|    a");
    vim("|a", { "editor.indent_width": 2 }).keys(">>").is("|  a");
  });

  it("a count shifts that many lines; empty lines stay", () => {
    vim("|a\n\nb\nc").keys("3>>").is("|    a\n\n    b\nc");
    vim("a\n|b").keys("5>>").is("a\n|    b");
  });

  it("noexpandtab makes tabs and spaces from editor.tab_width", () => {
    vim("|a", {
      "editor.insert_spaces": false,
      "editor.tab_width": 4,
      "editor.indent_width": 6,
    })
      .keys(">>")
      .is("|\t  a");
  });

  it("<< never goes below zero and partial indents drop to it", () => {
    vim("  |a", { "editor.indent_width": 4 }).keys("<lt><lt>").is("|a");
    vim("      |a", { "editor.indent_width": 4 }).keys("<lt><lt>").is("  |a");
  });

  it("a failing motion fails the command", () => {
    const v = vim("|a").keys(">j");
    v.is("|a");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("visual: `>` once, `3>` three times, linewise and blockwise", () => {
    vim("[|a\nb]\nc", {}, "visualLine").keys(">").is("|    a\n    b\nc");
    vim("[|a\nb]", {}, "visualLine")
      .keys("3>")
      .is("|            a\n            b");
    vim("a[bc\nd|e]f", {}, "visualBlock").keys(">").is("a|    bc\nd    ef");
    vim("a[   | ]b", {}, "visualBlock").keys("<lt>").is("a|b");
  });

  it("says nothing of what it did: the lines are on screen", () => {
    const v = vim("|a\nb\nc").keys("3>>");
    expect(v.engine.message).toBeUndefined();
  });

  it("works at every cursor, a shared line once", () => {
    vim("|a\nb\n|c\nd").keys(">>").is("|    a\nb\n|    c\nd");
    vim("|a\n|b").keys(">>").is("|    a\n|    b");
  });

  it("repeats with `.`", () => {
    vim("|a\nb").keys(">>j.").is("    a\n|    b");
  });
});

describe("=", () => {
  it("keeps the previous line's indent, the first line of the file gets none", () => {
    vim("  a\n|b\n    c").keys("==").is("  a\n|  b\n    c");
    vim("  |a").keys("==").is("|a");
  });

  it("a run of lines takes the indent above it; blank lines are emptied", () => {
    vim("  x\n|a\n\n    b\n   c").keys("4==").is("  x\n|  a\n\n  b\n  c");
  });

  it("the cursor keeps its column on the first line", () => {
    vim("  x\nabc|d").keys("==").is("  x\n  a|bcd");
  });

  it("at every cursor", () => {
    vim("  x\n|a\n  y\n|b").keys("==").is("  x\n|  a\n  y\n|  b");
  });
});

describe("a selection that ends in a line end", () => {
  it("does not shift the line after it", () => {
    vim("a\n|\nb").keys("v>").is("a\n|\nb");
  });
});
