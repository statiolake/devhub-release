import { describe, expect, it } from "vitest";
import { defineOperator } from "../registry";
import { vim } from "../testing/vim";

// `c` is another task's; this stands in under its id.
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

function check(from: string, keys: string, to: string): void {
  vim(from, { entries: [change] })
    .keys(keys)
    .is(to);
}

describe("word motions", () => {
  it("w b e ge W B E", () => {
    check("|foo bar.baz  qux", "w", "foo |bar.baz  qux");
    check("|foo bar.baz  qux", "3w", "foo bar.|baz  qux");
    check("|foo bar.baz  qux", "2W", "foo bar.baz  |qux");
    check("foo\n\n|bar", "b", "foo\n|\nbar");
    check("foo bar.baz  |qux", "b", "foo bar.|baz  qux");
    check("foo bar.baz  |qux", "B", "foo |bar.baz  qux");
    check("|foo bar", "e", "fo|o bar");
    check("fo|o bar", "e", "foo ba|r");
    check("foo\n|bar", "w", "foo\nba|r");
    check("|foo\n  bar", "w", "foo\n  |bar");
    check("foo ba|r", "ge", "fo|o bar");
    check("|foo.bar baz", "E", "foo.ba|r baz");
    check("foo bar.ba|z", "gE", "fo|o bar.baz");
    check("foo\n\n|bar", "ge", "foo\n|\nbar");
  });

  it("w lands on an empty line, and on the last character of the buffer", () => {
    check("|foo\n\nbar", "ww", "foo\n\n|bar");
    check("foo ba|r", "w", "foo ba|r");
    check("foo |bar", "w", "foo ba|r");
  });

  it("a motion that cannot move fails the command", () => {
    // Vim beeps, so a macro stops; the cursor stays
    for (const [from, keys] of [
      ["fo|o", "w"],
      ["|foo", "b"],
      ["fo|o", "e"],
      ["|foo", "ge"],
    ]) {
      const v = vim(from, { entries: [change] });
      const before = v.notation();
      v.keys(keys);
      expect(v.notation()).toBe(before);
      expect(v.engine.lastFailed).toBe(true);
    }
  });

  it("a count that runs out part-way moves as far as it can, and fails", () => {
    // Vim moves, then beeps (a macro stops)
    for (const [from, keys, to] of [
      ["|a b c", "5w", "a b |c"],
      ["|a b c", "5W", "a b |c"],
      ["|ab cd", "9e", "ab c|d"],
      ["|ab cd", "9E", "ab c|d"],
      ["\nfoo b|ar", "9b", "|\nfoo bar"],
      ["\nfoo b|ar", "9ge", "|\nfoo bar"],
    ]) {
      const v = vim(from, { entries: [change] })
        .keys(keys)
        .is(to);
      expect(v.engine.lastFailed, `${from} ${keys}`).toBe(true);
    }
  });

  it("after w and e the operator goes on where the count ran out; after b it fails", () => {
    const d = vim("|a b c").keys("d5w").is("|");
    expect(d.engine.lastFailed).toBe(false);
    vim("|ab cd").keys("d9e").is("|");
    const b = vim("\nfoo b|ar").keys("d9b").is("\nfoo b|ar");
    expect(b.engine.lastFailed).toBe(true);
  });

  it("N cursors: one that ran out moves too, and the command succeeds where another did not", () => {
    const v = vim("|a b c |d e").keys("3w").is("a b c |d |e");
    expect(v.engine.lastFailed).toBe(false);
    const w = vim("|a b |c").keys("5w").is("a b |c");
    expect(w.engine.lastFailed).toBe(true);
  });

  it("a count that runs out of text goes as far as b and ge can", () => {
    check("a |b", "5b", "|a b");
    check("fo|o", "5ge", "|foo");
  });

  it("words end where the script changes", () => {
    check("|漢字ひらがなカタカナ", "w", "漢字|ひらがなカタカナ");
    check("|漢字ひらがなカタカナ", "ww", "漢字ひらがな|カタカナ");
    check("|カタカナ漢字", "w", "カタカナ|漢字");
    check("|全角ＡＢＣ１２３です", "ww", "全角ＡＢＣ１２３|です");
    check("|fooバーbaz_qux", "w", "foo|バーbaz_qux");
    check("|fooバーbaz_qux", "ww", "fooバー|baz_qux");
    check("|漢字、。「かな」", "w", "漢字|、。「かな」");
    check("|漢字、。「かな」", "ww", "漢字、。「|かな」");
    check("|絵文字😀😀だ", "w", "絵文字|😀😀だ");
    check("|絵文字😀😀だ", "ww", "絵文字😀😀|だ");
    check("|すごーいカナ", "w", "すごーい|カナ");
    check("日本語の文章|を", "b", "日本語の|文章を");
    check("|日本語の文章", "e", "日本|語の文章");
    check("|日本語の文章", "ee", "日本語|の文章");
    check("日本語の文|章", "ge", "日本語|の文章");
    check("|漢字　かな", "w", "漢字　|かな");
  });

  it("W B E stay whitespace-delimited", () => {
    check("|漢字ひらがな foo", "W", "漢字ひらがな |foo");
    check("漢字ひらがな f|oo", "B", "漢字ひらがな |foo");
    check("|漢字ひらがな foo", "E", "漢字ひらが|な foo");
  });

  it("moves every cursor, and a cursor that cannot move stays", () => {
    check("|foo bar\n|baz qux", "w", "foo |bar\nbaz |qux");
    check("|a b c\nx |y", "2w", "a b |c\nx |y");
    check("|foo bar\nba|z", "e", "fo|o bar\nba|z");
    check("fo|o b|ar", "b", "|foo |bar");
  });
});

describe("operators with word motions", () => {
  it("dw, d2w, de", () => {
    check("|foo bar baz", "dw", "|bar baz");
    check("|foo bar baz", "2dw", "|baz");
    check("|foo bar baz", "d2w", "|baz");
    check("|foo bar", "de", "| bar");
    check("|foo bar", "dW", "|bar");
    check("foo ba|r", "db", "foo |r");
    check("foo ba|r", "dge", "f|o");
  });

  it("dw at the end of a line stops there", () => {
    check("foo |bar", "dw", "foo| ");
    check("foo |bar\nbaz", "dw", "foo| \nbaz");
    check("    |foo\n  bar", "dw", "   | \n  bar");
    check("a\n|\nb", "dw", "a\n|b");
    check("|foo bar\nbaz", "3dw", "|");
    check("|a b c d e f", "2d2w", "|e f");
    check("fo|o", "dw", "f|o");
    check("a|", "dw", "|");
  });

  it("dw with N cursors", () => {
    check("|foo bar\n|baz qux", "dw", "|bar\n|qux");
    check("|foo bar\nx |baz", "dw", "|bar\nx| ");
  });

  it("cw and cW are ce and cE, on a blank like dw", () => {
    check("|a b", "cwX<Esc>", "|X b");
    check("|foo bar", "c2wX<Esc>", "|X");
    check("a|  b", "cwX<Esc>", "a|Xb");
    check("|foo bar", "cwX<Esc>", "|X bar");
    check("fo|o bar", "cwX<Esc>", "fo|X bar");
    check("|foo.bar baz", "cWX<Esc>", "|X baz");
    check("|foo.bar baz", "cwX<Esc>", "|X.bar baz");
  });

  it("cw with N cursors", () => {
    check("|foo bar\n|baz qux", "cwX<Esc>", "|X bar\n|X qux");
  });
});
