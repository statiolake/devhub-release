/**
 * Ex lines run through the entries: ranges resolved, the spans with N
 * cursors and N selections, `|`, one undo step, the errors. Ported from
 * devhubVim's `resolveExAddress` cases (`vimText.test.ts`) and the
 * command-line engine suite of `vimCmdline.test.ts`, with stand-in
 * entries that record what they were given.
 */

import { describe, expect, it } from "vitest";
import type { ExCommand } from "../context";
import { defineEx } from "../registry";
import { vim } from "../testing/vim";
import { exSpans } from "./dispatch";

function spy() {
  const seen: { command: ExCommand; count: number | undefined }[] = [];
  const entry = defineEx({
    name: "spy",
    title: "spy",
    english: "test",
    range: true,
    bang: true,
    bar: true,
    args: "raw",
    register: true,
    count: true,
    run(ctx, command) {
      seen.push({ command, count: ctx.count });
    },
  });
  const spans = () => seen.map((s) => s.command.spans);
  return { entry, seen, spans };
}

/** `:mark`: a `!` at the end of each line of its spans (each cursor's line by default). */
const mark = defineEx({
  name: "mark",
  title: "mark",
  english: "test",
  range: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    for (const span of exSpans(ctx, command, ".")) {
      for (let l = span.start; l <= span.end; l++) {
        const end = ctx.buffer.getLineMaxColumn(l);
        ctx.edit(
          {
            startLineNumber: l,
            startColumn: end,
            endLineNumber: l,
            endColumn: end,
          },
          "!",
        );
      }
    }
  },
});

/** `:boom`: fails from its second run on. */
function boom() {
  let runs = 0;
  const entry = defineEx({
    name: "boom",
    title: "boom",
    english: "test",
    args: "none",
    bar: true,
    run(ctx) {
      runs++;
      if (runs >= 2) ctx.error("E999: boom");
      else ctx.message(`ran ${String(runs)}`);
    },
  });
  return { entry, runs: () => runs };
}

const span = (start: number, end = start) => ({ start, end });

describe("ex ranges resolved", () => {
  it("lines, . $ %, offsets; none typed is undefined", () => {
    const s = spy();
    const v = vim("a\n|b\nc\nd\ne", { entries: [s.entry] });
    v.keys(":2,3spy<CR>:%spy<CR>:spy<CR>:.+1,$-1spy<CR>:-spy<CR>");
    expect(s.spans()).toEqual([
      [span(2, 3)],
      [span(1, 5)],
      undefined,
      [span(3, 4)],
      [span(1)],
    ]);
    // the command did not move the cursor
    v.is("a\n|b\nc\nd\ne");
  });

  it("; counts from the address before; a backwards range is turned around", () => {
    const s = spy();
    vim("|a\nb\nc\nd\ne\nf", { entries: [s.entry] }).keys(
      ":2;+3spy<CR>:4,2spy<CR>:0spy<CR>",
    );
    expect(s.spans()).toEqual([[span(2, 5)], [span(2, 4)], [span(1)]]);
  });

  it("past the end or before the start is E16; a range alone goes to the last line", () => {
    const s = spy();
    const v = vim("a\n|b", { entries: [s.entry] }).keys(":3spy<CR>");
    expect(v.engine.message).toEqual({
      text: "E16: 範囲が正しくありません",
      error: true,
    });
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":.-3spy<CR>");
    expect(v.engine.message?.text).toBe("E16: 範囲が正しくありません");
    expect(s.seen).toHaveLength(0);
    v.keys(":99<CR>").is("a\n|b");
    v.keys(":0<CR>").is("|a\nb");
  });

  it("marks: 'a, '' and E20", () => {
    const s = spy();
    const v = vim("a\nb\n|c\nd", { entries: [s.entry] });
    v.keys("ma:'a,$spy<CR>");
    expect(s.spans()).toEqual([[span(3, 4)]]);
    v.keys(":'b spy<CR>");
    expect(v.engine.message).toEqual({
      text: "E20: マークが設定されていません",
      error: true,
    });
    v.keys("gg:'aspy<CR>");
    expect(s.spans()[1]).toEqual([span(3)]);
  });

  it("patterns: the next or previous line matching, around the buffer, and the last search after", () => {
    const s = spy();
    const v = vim("foo\n|bar\nfoo\nbaz\nfoo", { entries: [s.entry] });
    v.keys(":/foo/spy<CR>:?foo?spy<CR>:/foo/+1spy<CR>:/ba/,/foo/spy<CR>");
    expect(s.spans()).toEqual([[span(3)], [span(1)], [span(4)], [span(3, 4)]]);
    // the current line's own match counts only around the end
    v.keys(":/bar/spy<CR>");
    expect(s.spans()[4]).toEqual([span(2)]);
    // the pattern is the last search: `n` and `\/` find it
    v.keys(":\\/spy<CR>");
    expect(s.spans()[5]).toEqual([span(2)]);
    v.keys(":/nope/spy<CR>");
    expect(v.engine.message).toEqual({
      text: "E486: 見つかりません: nope",
      error: true,
    });
    const w = vim("|foo\nbar", {
      entries: [s.entry],
      options: { "editor.wrap_scan": false },
    });
    w.keys(":/foo/spy<CR>");
    expect(w.engine.message?.text).toBe(
      "E385: 末尾まで検索しましたが見つかりません: foo",
    );
    expect(
      vim("|a", { entries: [s.entry] }).keys(":\\/spy<CR>").engine.message
        ?.text,
    ).toBe("E35: 以前の検索パターンがありません");
  });

  it("a count after the name: from the range's last line, or each cursor's", () => {
    const s = spy();
    vim("|a\nb\nc\nd\ne\nf", { entries: [s.entry] }).keys(
      ":spy 2<CR>:2,3spy 3<CR>:spy x 9<CR>",
    );
    expect(s.spans()).toEqual([[span(1, 2)], [span(3, 5)], [span(1, 6)]]);
    expect(s.seen[2].command).toMatchObject({ register: "x", count: 9 });
  });

  it("N cursors: a relative range is one span per cursor, merged; one that names lines is one", () => {
    const s = spy();
    const v = vim("|a\n|b\nc\n|d\ne\nf", { entries: [s.entry] });
    v.keys(":.spy<CR>:.,.+1spy<CR>:2,3spy<CR>:+2spy<CR>");
    expect(s.spans()).toEqual([
      [span(1), span(2), span(4)],
      [span(1, 3), span(4, 5)],
      [span(2, 3)],
      [span(3), span(4), span(6)],
    ]);
    // two cursors on one line: the line once
    const t = spy();
    vim("|a |b\nc", { entries: [t.entry] }).keys(":.spy<CR>");
    expect(t.spans()).toEqual([[span(1)]]);
  });
});

describe("the ex line", () => {
  it("| runs the commands in order, in one undo step", () => {
    const v = vim("|a\nb\nc", { entries: [mark] });
    v.keys(":mark|2mark|%mark<CR>").is("|a!!\nb!!\nc!");
    v.keys("u").is("|a\nb\nc");
  });

  it("stops at the first command that fails, after the ones before ran", () => {
    const v = vim("|a\nb", { entries: [mark] });
    v.keys(":mark|frob|2mark<CR>").is("|a!\nb");
    expect(v.engine.message).toEqual({
      text: "E492: そのコマンドはありません: frob",
      error: true,
    });
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":mark|9mark|2mark<CR>").is("|a!!\nb");
    expect(v.engine.message?.text).toBe("E16: 範囲が正しくありません");
  });

  it("an empty line runs nothing and does not fail", () => {
    const v = vim("|a", { entries: [mark] }).keys(":<CR>");
    expect(v.engine.lastFailed).toBe(false);
    v.keys(": : <CR>").is("|a");
  });

  it("the ex command does not get the count or the register typed before :", () => {
    const s = spy();
    vim("|a\nb\nc\nd", { entries: [s.entry] }).keys('3:spy<CR>"a2:spy<CR>');
    expect(s.spans()).toEqual([[span(1, 3)], [span(1, 2)]]);
    expect(s.seen.map((x) => [x.count, x.command.register])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });
});

describe(": in visual mode", () => {
  it("starts with '<,'>, leaves visual mode, and is the selection's lines", () => {
    const s = spy();
    const v = vim("a\n|b\nc\nd", { entries: [s.entry] });
    v.keys("vj:");
    expect(v.cmdline?.text).toBe("'<,'>");
    v.keys("spy<CR>");
    expect(s.spans()).toEqual([[span(2, 3)]]);
    v.isMode("normal");
    expect(v.register(":")?.values).toEqual([["'<,'>spy"]]);
  });

  it("N selections are N spans", () => {
    const s = spy();
    const v = vim("|a\nb\nc\n|d\ne\nf", { entries: [s.entry, mark] });
    v.keys("vj:spy<CR>");
    expect(s.spans()).toEqual([[span(1, 2), span(4, 5)]]);
    v.keys("gvk:mark<CR>").is("|a!\nb\nc\n|d!\ne\nf");
  });

  it("<Esc> on the line leaves visual mode for normal; gv selects again", () => {
    const v = vim("|ab\ncd");
    v.keys("vj:<Esc>").isMode("normal");
    v.keys("gv").isMode("visual");
    // `/` keeps visual mode (Vim)
    v.keys("/<Esc>").isMode("visual");
  });

  it("a macro records what was typed after the line's start, and replays it there", () => {
    const v = vim("|a\nb\nc\nd\ne", { entries: [mark] });
    v.keys("qaVj:mark<CR>q");
    expect(v.register("a")?.values).toEqual([["Vj:mark<CR>"]]);
    v.is("a!\n|b!\nc\nd\ne");
    v.keys("j@a").is("a!\nb!\nc!\n|d!\ne");
    // a line whose start was deleted is typed again whole
    const w = vim("|a\nb\nc", { entries: [mark] });
    w.keys("qb3:<C-u>2mark<CR>q");
    expect(w.register("b")?.values).toEqual([["3:<C-u>2mark<CR>"]]);
    w.keys("@b").is("|a\nb!!\nc");
    // and a count's start the same
    const x = vim("|a\nb\nc\nd", { entries: [mark] });
    x.keys("qc2:mark<CR>q").is("|a!\nb!\nc\nd");
    expect(x.register("c")?.values).toEqual([["2:mark<CR>"]]);
    x.keys("jj@c").is("a!\nb!\n|c!\nd!");
  });
});

describe('":, the history and @:', () => {
  it('": is the last line typed, run or not; @: runs it again', () => {
    const v = vim("|a\nb\nc", { entries: [mark] });
    v.keys(":mark<CR>");
    expect(v.register(":")?.values).toEqual([["mark"]]);
    v.keys("j@:").is("a!\n|b!\nc");
    v.keys(":frob<CR>");
    expect(v.register(":")?.values).toEqual([["frob"]]);
  });

  it("3@: stops at the first repetition that fails", () => {
    const b = boom();
    const v = vim("|a", { entries: [b.entry] });
    v.keys(":boom<CR>");
    expect(b.runs()).toBe(1);
    v.keys("3@:");
    expect(b.runs()).toBe(2);
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.text).toBe("E999: boom");
  });

  it("the : history is the window's, the lines typed in the command line; / ? read the search history", () => {
    // Kept by main for every line (`page/commandHistory.ts`); a line run
    // by fed keys is not typed, and is not added (`:help cmdline-history`).
    const v = vim("|foo bar", {
      entries: [mark],
      commandHistory: ["mark", "noh"],
    });
    v.keys(":mark<CR>:<Up>");
    expect(v.cmdline?.text).toBe("noh");
    v.keys("<Up>");
    expect(v.cmdline?.text).toBe("mark");
    v.keys("<Esc>/bar<CR>?<Up>");
    expect(v.cmdline?.text).toBe("bar");
    v.keys("<Esc>");
  });

  it("a line naming DevHub's command is DevHub's, however it came: typed or by @: (DevHubLines)", () => {
    const ran: string[] = [];
    const v = vim("|a", {
      entries: [mark],
      devhub: {
        owns: (line) => line.trim().startsWith("new_workspace"),
        run: (line) => ran.push(line),
      },
    });
    v.keys(":new_workspace<CR>");
    expect(ran).toEqual(["new_workspace"]);
    // `@:` runs it again as it ran: DevHub's, not E492.
    v.keys("@:");
    expect(ran).toEqual(["new_workspace", "new_workspace"]);
    expect(v.engine.message?.text ?? "").not.toMatch(/E492/u);
    // The Editor's own lines stay the Editor's.
    v.keys(":mark<CR>").is("|a!");
  });

  it("CTRL-R inserts a register in the line", () => {
    const v = vim("|a\nb", { entries: [mark] });
    v.keys('"xyiw:2<C-r>x');
    expect(v.cmdline?.text).toBe("2a");
    v.keys("<C-w>2mark<CR>").is("|a\nb!");
  });
});
