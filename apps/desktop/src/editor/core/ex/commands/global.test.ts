/** `:g` and `:v`. */

import { describe, expect, it } from "vitest";
import { defineEx } from "../../registry";
import { vim as makeVim } from "../../vim.testKit";
import { parseGlobal } from "./global";

/** Stand-in for `:d`. */
const del = defineEx({
  name: "delete",
  title: "delete",
  english: "test",
  abbreviation: "d",
  range: true,
  args: "none",
  run(ctx, command) {
    const spans = command.spans ?? [
      ...ctx.cursors.cursors.map((c) => ({
        start: c.head.lineNumber,
        end: c.head.lineNumber,
      })),
    ];
    const last = ctx.buffer.getLineCount();
    for (const { start, end } of spans) {
      ctx.edit(
        end < last
          ? {
              startLineNumber: start,
              startColumn: 1,
              endLineNumber: end + 1,
              endColumn: 1,
            }
          : {
              startLineNumber: Math.max(start - 1, 1),
              startColumn:
                start > 1 ? ctx.buffer.getLineMaxColumn(start - 1) : 1,
              endLineNumber: end,
              endColumn: ctx.buffer.getLineMaxColumn(end),
            },
        "",
      );
    }
  },
});
const vim = (text: string) => makeVim(text, { entries: [del] });

describe("parseGlobal", () => {
  it("the argument", () => {
    expect(parseGlobal("/x/d")).toMatchObject({ pattern: "x", command: "d" });
    expect(parseGlobal("!a\\!b!s/a/b/")).toMatchObject({
      pattern: "a!b",
      command: "s/a/b/",
    });
    expect(parseGlobal("/x/")).toMatchObject({ pattern: "x", command: "p" });
    expect(parseGlobal("x")).toBeUndefined();
  });
});

describe(":g :v", () => {
  it("a line joined to the one before is not visited after", () => {
    const joins = (text: string) => makeVim(text);
    joins("|a1\na2\na3\na4\nb").keys(":g/a/j<CR>").is("a1 a2\n|a3 a4\nb");
    joins("|a1\na2\na3\na4\nb")
      .keys(":g/a/normal J<CR>")
      .is("a1 a2\na3| a4\nb");
  });

  it("u goes back to where it was typed", () => {
    vim("xa\nb\nxc\nd|e").keys(":g/x/d<CR>u").is("xa\nb\nxc\nd|e");
  });

  it("with :d :s :normal, one undo step", () => {
    vim("|a1\nb\na2\nc").keys(":g/a/d<CR>").is("b\n|c");
    expect(vim("|a1\nb\na2\nc").keys(":v/a/d<CR>").buffer.getValue()).toBe(
      "a1\na2",
    );
    vim("|a1\nb\na2").keys(":g/a/s/\\d/X/<CR>").is("aX\nb\n|aX");
    const v = vim("|a1\nb\na2\nc").keys(":g/a/d<CR>u");
    v.is("|a1\nb\na2\nc");
  });

  it("leaves the cursor where the last command did, and :s nothing to repeat", () => {
    makeVim("|x\n  ab a").keys(":g/a/normal $x<CR>").is("x\n  ab| ");
    const v = makeVim("|xa").keys(":g/a/y<CR>:&&<CR>").is("|xa");
    expect(v.engine.lastFailed).toBe(true);
    makeVim("|a1\n  b\na2\n  c").keys(":g/a/d<CR>").is("  b\n  |c");
    vim("|x\n  a\t").keys(":g/a/s/a/b/<CR>").is("x\n  |b\t");
  });

  it(":g! is :v; a range limits it", () => {
    expect(vim("|a\nb\na").keys(":g!/a/d<CR>").buffer.getValue()).toBe("a\na");
    vim("|a\na\na\na").keys(":2,3g/a/s/a/b/<CR>").is("a\nb\n|b\na");
  });

  it("no match is a message; the default shows the lines; | belongs to the command", () => {
    const v = vim("|a\nb");
    v.keys(":g/z/d<CR>");
    expect(v.engine.message?.text).toBe("見つかりません: z");
    v.keys(":v/[ab]/d<CR>");
    expect(v.engine.message?.text).toBe(
      "パターンが全ての行で見つかりました: [ab]",
    );
    v.keys(":g/b/<CR>");
    expect(v.engine.message?.text).toBe("b");
    vim("|a\nb\na").keys(":g/a/s/a/x/ | s/x/y/<CR>").is("y\nb\n|y");
  });

  it("errors, the last search, a failing command stops it", () => {
    const v = vim("|a\nb\na");
    v.keys(":g<CR>");
    expect(v.engine.message?.text).toBe("以前の検索パターンがありません");
    v.keys(":gx<CR>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":g/(/d<CR>");
    expect(v.engine.message?.code).toBe("E383");
    v.keys(":g/a/s/q/z/<CR>");
    expect(v.engine.message?.text).toBe("見つかりません: q");
    v.keys("n").is("|a\nb\na");
  });

  it("N cursors: collapses to one; :g in :g", () => {
    vim("|a\nb\n‖a").keys(":g/a/d<CR>").is("|b");
    expect(vim("|a\nb").keys(":g/a/g/b/d<CR>").engine.message?.text).toBe(
      "見つかりません: b",
    );
  });
});
