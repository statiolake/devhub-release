/**
 * One command is one change, undo and redo, insert sessions and `.`
 * (`docs/editor.md` "Undo, change grouping and `.`"), with N cursors too.
 * `w`, `c` and `f` are the stand-ins below, under their ids.
 */

import { describe, expect, it } from "vitest";
import type { MotionResult } from "./context";
import type { Pos } from "./types";
import {
  defineAction,
  defineInsertAction,
  defineMotion,
  defineOperator,
  defineState,
} from "./registry";
import { vim as harness } from "./vim.testKit";

const wordForward = defineMotion({
  id: "wordForward",
  keys: ["w"],
  type: "exclusive",
  run(ctx, cursor, count): Pos | MotionResult | undefined {
    const { lineNumber } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    let at = cursor.head.column - 1;
    if (ctx.operator === "change" && /\S/u.test(text[at] ?? "")) {
      // `cw` is `ce`
      const end = at + (/^\S*/u.exec(text.slice(at))?.[0].length ?? 1) - 1;
      return { pos: { lineNumber, column: end + 1 }, type: "inclusive" };
    }
    for (let i = 0; i < count; i++) {
      const next = text.slice(at).search(/\s\S/u);
      if (next < 0) {
        return ctx.operator
          ? { lineNumber, column: text.length + 1 }
          : undefined;
      }
      at += next + 1;
    }
    return { lineNumber, column: at + 1 };
  },
});

const change = defineOperator({
  id: "change",
  keys: ["c"],
  run(ctx, targets) {
    for (const t of targets) {
      if (t.type !== "char") continue;
      ctx.edit(t.range, "");
      ctx.placeCursor(t.cursor, {
        lineNumber: t.range.startLineNumber,
        column: t.range.startColumn,
      });
    }
    ctx.startInsert();
  },
});

const findForward = defineMotion({
  id: "findForward",
  keys: ["f"],
  type: "inclusive",
  chars: 1,
  run(ctx, cursor, count): Pos | undefined {
    const text = ctx.buffer.getLineContent(cursor.head.lineNumber);
    let at = cursor.head.column - 1;
    for (let i = 0; i < count; i++) {
      at = text.indexOf(ctx.chars[0], at + 1);
      if (at < 0) return undefined;
    }
    return { lineNumber: cursor.head.lineNumber, column: at + 1 };
  },
});

const vim = (text: string) =>
  harness(text, { entries: [wordForward, change, findForward] });

describe("u and CTRL-R, a count repeats them", () => {
  it("undo and redo by steps, counts", () => {
    const v = vim("|a b c d e").keys("dwdwdw");
    expect(v.buffer.getValue()).toBe("d e");
    v.keys("3u");
    expect(v.buffer.getValue()).toBe("a b c d e");
    v.keys("2<C-r>");
    expect(v.buffer.getValue()).toBe("c d e");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("b c d e");
    v.isMode("normal");
  });

  it("u with nothing to undo does nothing, says nothing, and fails", () => {
    const v = vim("|abc").keys("u");
    v.is("|abc");
    expect(v.engine.message).toBeUndefined();
    expect(v.engine.lastFailed).toBe(true);
    const redone = vim("|abc").keys("<C-r>");
    expect(redone.engine.message).toBeUndefined();
    expect(redone.engine.lastFailed).toBe(true);
  });

  it("u puts back the cursors the change started from; CTRL-R those it left", () => {
    vim("ab|cd").keys("xu").is("ab|cd");
    vim("ab|cd").keys("xu<C-r>").is("ab|d");
    vim("a|bcd").keys("dwu").is("a|bcd");
  });

  it("u after a visual change goes to the selection's start, for . to repeat it", () => {
    vim("a\n|b\nc\nd").keys("Vjdu").is("a\n|b\nc\nd");
    vim("a\n|b\nc\nd").keys("Vjdu.").is("a\n|d");
    vim("a |bcd e").keys("veduw").is("a bcd |e");
    vim("a|bc\ndef").keys("<C-v>hjdu").is("|abc\ndef");
    vim("|a\nb\nc").keys("VjJu").is("|a\nb\nc");
  });

  it("an insert is one step here (the fake view makes no typing stops)", () => {
    const v = vim("|x").keys("ifoo bar<CR>baz<Esc>");
    expect(v.buffer.getValue()).toBe("foo bar\nbazx");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("x");
    v.is("|x");
  });

  it("Cmd+Z and Shift+Cmd+Z are u and CTRL-R, and undo inside insert mode", () => {
    vim("|abc").keys("x<D-z>").is("|abc");
    vim("|abc").keys("x<D-z><D-S-z>").is("|bc");
    const v = vim("|abc").keys("ixy<D-z>");
    v.isMode("insert");
    expect(v.buffer.getValue()).toBe("abc");
  });

  it("N cursors: one command is one undo step, and u puts all of them back", () => {
    const v = vim("|ab\n|cd\n‖ef").keys("x");
    v.is("|b\n|d\n‖f");
    v.keys("u").is("|ab\n|cd\n‖ef");
    v.keys("<C-r>").is("|b\n|d\n‖f");
    v.keys("u");
    expect(v.engine.undo(1)).toBe(0);
  });
});

describe("c and insert, dot repeat, undo", () => {
  it("c starts an insert in the same undo step", () => {
    vim("|foo bar").keys("cwbaz<Esc>").is("ba|z bar");
    vim("|foo bar").keys("cwbaz<Esc>u").is("|foo bar");
  });

  it(". repeats a change with its insert", () => {
    vim("|foo bar baz").keys("cwX<Esc>w.").is("X |X baz");
    vim("|a b c d").keys("dw..").is("|d");
    vim("|a,b,c,d").keys("df,.").is("|c,d");
    // the insert types where the command put the cursors (`a` moves right)
    vim("|abcd").keys("ax<Esc>l.").is("axb|xcd");
  });

  it("u and CTRL-R over several changes", () => {
    vim("|a b c d").keys("dwdwuu").is("|a b c d");
    expect(vim("|a b c d").keys("dwdwuu<C-r>").buffer.getValue()).toBe("b c d");
    vim("|ab").keys("ixyz<Esc>u").is("|ab");
  });

  it("a count on an insert types it again, in one undo step", () => {
    vim("|ab").keys("3ix<Esc>").is("xx|xab");
    vim("|ab").keys("3ix<Esc>u").is("|ab");
    vim("|ab").keys("2axy<Esc>").is("axyx|yb");
  });

  it("a count before . replaces the recorded one", () => {
    vim("|a b c d e").keys("dw3.").is("|e");
    vim("|abcdef").keys("2x3.").is("|f");
    // and is the count of the next .
    vim("|abcdefg").keys("x2..").is("|fg");
    vim("|ab").keys("ix<Esc>3.").is("xx|xxab");
  });

  it(". is one undo step, the insert included", () => {
    vim("|foo bar baz").keys("cwX<Esc>w.u").is("X |bar baz");
  });

  it(". after a visual operator acts on the same amount of text, from each cursor", () => {
    vim("[|ab]cdefg").keys("d.").is("|efg");
    harness("[|a\nb]\nc\nd\ne", { mode: "visualLine" }).keys("d.").is("|e");
    vim("[|ab\ncd]e\nfg\nhi\njk")
      .keys("d")
      .is("|e\nfg\nhi\njk")
      .keys(".")
      .is("|\nhi\njk");
  });

  it("insert mode types at every cursor", () => {
    vim("|ab\n|cd\n‖ef").keys("ixy<Esc>").is("x|yab\nx|ycd\nx‖yef");
    vim("|ab\n|cd").keys("i1<CR>2<BS>3<Esc>").is("1\n‖3ab\n1\n|3cd");
  });

  it(". from one cursor applies at three", () => {
    const v = vim("|ab\ncd\nef").keys("x");
    v.is("|b\ncd\nef");
    const three = harness("|b\n|cd\n‖ef", {
      entries: [wordForward, change, findForward],
    });
    three.keys("x.").is("|\n|\n‖");
    // a change with an insert, made at one cursor, repeated at three
    const w = vim("|foo bar").keys("cwX<Esc>");
    w.is("|X bar");
    const many = harness("|a b\n|c d\n‖e f", {
      entries: [wordForward, change, findForward],
    });
    many.keys("cwX<Esc>").keys("w.").is("X |X\nX |X\nX ‖X");
  });

  it("a throw in an insert leaves no insert session behind", () => {
    const boom = defineAction({
      title: "テスト",
      english: "Test",
      id: "test.boom",
      keys: ["<F4>"],
      run() {
        throw new Error("boom");
      },
    });
    const v = harness("|ab", { entries: [boom] });
    v.keys("ix");
    expect(() => v.keys("<Esc><F4>")).toThrow("boom");
    v.keys("ay<Esc>").is("x|yab");
  });
});

describe("what an insert does as it begins, and i_CTRL-O", () => {
  // Test-only keys, built as `o` and `<C-o>` are.
  const openBelow = defineAction({
    title: "テスト",
    english: "Test",
    id: "test.openBelow",
    keys: ["<F9>"],
    repeatable: true,
    run(ctx, count) {
      ctx.cursors.cursors.forEach((c, i) =>
        ctx.placeCursor(i, {
          lineNumber: c.head.lineNumber,
          column: ctx.buffer.getLineMaxColumn(c.head.lineNumber),
        }),
      );
      ctx.startInsert({
        count,
        beforeEach: (insert) => insert.insert.newline(),
      });
    },
  });
  const oneCommand = defineInsertAction({
    id: "test.oneCommand",
    keys: ["<F10>"],
    run: (ctx) => ctx.oneNormalCommand(),
  });
  // Its beforeEach edits and places the cursors itself, numbered by repetition.
  const markEach = defineAction({
    title: "テスト",
    english: "Test",
    id: "test.markEach",
    keys: ["<F8>"],
    repeatable: true,
    run(ctx, count) {
      ctx.startInsert({
        count,
        beforeEach: (insert, repetition) =>
          insert.cursors.cursors.forEach((c, i) => {
            const ref = insert.edit(
              {
                startLineNumber: c.head.lineNumber,
                startColumn: c.head.column,
                endLineNumber: c.head.lineNumber,
                endColumn: c.head.column,
              },
              `(${repetition})`,
            );
            insert.placeCursor(i, (after) => {
              const r = after.rangeOf(ref);
              return { lineNumber: r.endLineNumber, column: r.endColumn };
            });
          }),
      });
    },
  });
  const v = (text: string) =>
    harness(text, { entries: [openBelow, oneCommand, markEach] });

  it("beforeEach runs as the insert begins, before each repetition and each ., unlogged", () => {
    v("  |a\nb").keys("<F9>x<Esc>").is("  a\n  |x\nb");
    v("|a\nb").keys("3<F9>ab<Esc>").is("a\nab\nab\na|b\nb");
    v("|a\nb").keys("<F9>ab<Esc>.").is("a\nab\na|b\nb");
    v("|a\nb").keys("<F9>ab<Esc>u").is("|a\nb");
    v("|a\n|b").keys("<F9>x<Esc>").is("a\n‖x\nb\n|x");
  });

  it("the insert types where beforeEach's edits and placements left the cursors", () => {
    v("|ab").keys("<F8>x<Esc>").is("(0)|xab");
    v("|ab").keys("2<F8>x<Esc>").is("(0)x(1)|xab");
    v("|ab").keys("<F8>x<Esc>.").is("(0)(0)|xxab");
    v("|ab\n|cd").keys("2<F8>x<Esc>").is("(0)x(1)|xab\n(0)x(1)|xcd");
    v("|ab\n|cd").keys("<F8>x<Esc>.").is("(0)(0)|xxab\n(0)(0)|xxcd");
  });

  it("i_CTRL-O: one normal-mode command, then the same insert again", () => {
    v("|abc").keys("ix<F10>xy<Esc>").is("x|ybc");
    const w = v("|abc").keys("ix<F10>");
    w.isMode("normal");
    w.keys("<Esc>").isMode("insert");
    // an unknown key is a command that failed: back to insert mode too
    w.keys("<F10><F12>").isMode("insert");
    // the command's keys are not in the insert log
    v("|abc").keys("ix<F10>xy<Esc>.").is("xx|yybc");
  });
});

describe("keys as if typed, and macros", () => {
  const saved = defineState<readonly string[]>({
    id: "test.saved",
    scope: "engine",
    init: () => [],
  });
  const record = defineAction({
    title: "テスト",
    english: "Test",
    id: "test.record",
    keys: ["<F2>"],
    run(ctx) {
      if (ctx.recording) ctx.set(saved, ctx.stopRecording());
      else ctx.startRecording("a");
    },
  });
  const play = defineAction({
    title: "テスト",
    english: "Test",
    id: "test.play",
    keys: ["<F3>"],
    run(ctx) {
      if (!ctx.feedKeys(ctx.get(saved))) ctx.fail();
    },
  });
  const entries = [wordForward, change, findForward, record, play];

  it("records the keys typed, without the keys that stop it, and feeds them back", () => {
    const v = harness("|a b c d e f", { entries });
    v.keys("<F2>dw<F2>");
    expect(v.engine.recording).toBeUndefined();
    v.keys("<F3>").is("|c d e f");
    v.keys("<F3><F3>").is("|e f");
  });

  it("records the command line typed, and a commit", () => {
    const v = harness("|a\nb\nc", { entries });
    v.keys("<F2>:3<CR><F2>").is("a\nb\n|c");
    v.keys(":1<CR><F3>").is("a\nb\n|c");
    const w = harness("|a,b,c", { entries })
      .keys("<F2>f")
      .commit(",")
      .keys("<F2>");
    w.is("a|,b,c");
    w.keys("<F3>").is("a,b|,c");
  });

  it("fed insert keys that edit (i_CTRL-W) leave the view's cursors where the next types", () => {
    const v = harness("|ab cd\nab cd\nab cd", { entries });
    v.keys("<F2>A<C-w>X<Esc>j<F2>").is("ab X\nab |cd\nab cd");
    v.keys("<F3>").is("ab X\nab X\nab |cd");
    harness("ab c|d\nab c|d\nab cd\nab cd\nab cd", { entries })
      .keys("<F2>A<C-w>X<Esc>jj<F2><F3>")
      .is("ab X\nab X\nab X\nab X\nab |cd");
  });

  it("fed keys stop at the first command that fails", () => {
    const v = harness("|ab", { entries });
    v.keys("<F2>xxxx<F2>4u");
    v.is("|ab");
    v.keys("<F3>");
    v.is("|");
    expect(v.engine.lastFailed).toBe(true);
  });
});
