/**
 * The text helpers (`text.ts`): graphemes, script classes and the words they
 * make, cells, and the text work of a few commands.
 */

import { graphemes } from "../../model/graphemes";
import { describe, expect, it } from "vitest";
import {
  keywordAt,
  wordPattern,
  ScriptClass,
  addToNumber,
  cellWidth,
  charClassAt,
  colOfVcol,
  graphemeStart,
  isKeywordClass,
  lastGraphemeStart,
  nextGrapheme,
  previousGrapheme,
  rot13,
  scriptClassAt,
  toggleCase,
  vcolOf,
  firstNonBlankIndex,
} from "./text";

const indices = (text: string) =>
  Array.from({ length: text.length }, (_, i) => i);
const classes = (line: string) =>
  indices(line).map((i) => scriptClassAt(line, i));

/** The words of `line` for `w`: runs of one non-blank class. */
function words(line: string): string[] {
  const out: string[] = [];
  let start = -1;
  let previous: number = ScriptClass.Blank;
  for (const g of graphemes(line)) {
    const cls = charClassAt(line, g.index, false);
    if (start >= 0 && cls !== previous) {
      out.push(line.slice(start, g.index));
      start = -1;
    }
    if (cls !== ScriptClass.Blank && start < 0) start = g.index;
    previous = cls;
  }
  if (start >= 0) out.push(line.slice(start));
  return out;
}

describe("graphemes", () => {
  it("are user-perceived characters: pairs, ZWJ sequences, flags, combining marks", () => {
    expect(graphemes("a😀👨‍👩‍👧🇯🇵é").map((g) => g.text)).toEqual([
      "a",
      "😀",
      "👨‍👩‍👧",
      "🇯🇵",
      "é",
    ]);
    expect(graphemes("")).toEqual([]);
  });

  it("start, next, previous and last", () => {
    const text = "a😀éb";
    // a=0, 😀=1..2, é=3..4, b=5
    expect(indices(text).map((i) => graphemeStart(text, i))).toEqual([
      0, 1, 1, 3, 3, 5,
    ]);
    expect(graphemeStart(text, 6)).toBe(6);
    expect(nextGrapheme(text, 0)).toBe(1);
    expect(nextGrapheme(text, 2)).toBe(3);
    expect(nextGrapheme(text, 5)).toBe(6);
    expect(nextGrapheme(text, 6)).toBe(6);
    expect(previousGrapheme(text, 5)).toBe(3);
    expect(previousGrapheme(text, 4)).toBe(1);
    expect(previousGrapheme(text, 0)).toBe(0);
    expect(lastGraphemeStart(text)).toBe(5);
    expect(lastGraphemeStart("ab👍🏽")).toBe(2);
    expect(lastGraphemeStart("")).toBe(0);
  });

  it("start and next agree with segmenting the whole line, which they do not", () => {
    const whole = (text: string) => {
      const starts = graphemes(text).map((g) => g.index);
      return {
        start: (i: number) => starts.filter((s) => s <= i).at(-1) ?? 0,
        next: (i: number) => starts.find((s) => s > i) ?? text.length,
      };
    };
    for (const text of [
      "ab🇯🇵🇺🇸🇫🇷cd",
      "x👨‍👩‍👧y👍🏽z",
      "かﾞきゃ漢字テスト、ｶﾞ",
      "e\u0301\u0301ab\r\ncd",
      "한국어ab각",
      "क्षab",
      "\u0600ab\u0600",
      "abc",
    ]) {
      const w = whole(text);
      for (let i = 0; i < text.length; i++) {
        expect(graphemeStart(text, i), `${text} ${String(i)}`).toBe(w.start(i));
        expect(nextGrapheme(text, i), `${text} ${String(i)}`).toBe(w.next(i));
      }
    }
  });
});

describe("script classes", () => {
  const {
    Blank,
    Punctuation,
    Word,
    Emoji,
    CjkPunctuation,
    Hiragana,
    Katakana,
    Kanji,
    FullwidthAlnum,
    Hangul,
  } = ScriptClass;

  it("classes", () => {
    expect(classes("漢ひカＡ１a_ -")).toEqual([
      Kanji,
      Hiragana,
      Katakana,
      FullwidthAlnum,
      FullwidthAlnum,
      Word,
      Word,
      Blank,
      Punctuation,
    ]);
    expect(classes("、。「」・")).toEqual(Array(5).fill(CjkPunctuation));
    expect(classes("々〆ーｰ한　")).toEqual([
      Kanji,
      Kanji,
      Katakana,
      Katakana,
      Hangul,
      Blank,
    ]);
    // both halves of a pair are the pair; a ZWJ sequence and a modifier are one emoji
    expect(classes("😀")).toEqual([Emoji, Emoji]);
    expect(classes("👨‍👩‍👧👍🏽").every((c) => c === Emoji)).toBe(true);
    // a combining mark is its base character's; ー after hiragana is hiragana
    expect(classes("é")).toEqual([Word, Word]);
    expect(classes("すごーい")).toEqual(Array(4).fill(Hiragana));
    expect(scriptClassAt("a", 1)).toBe(Blank);
  });

  it("charClassAt: CJK punctuation is punctuation, WORD folds every non-blank, past the end is blank", () => {
    expect(charClassAt("、", 0, false)).toBe(Punctuation);
    expect(charClassAt("漢a-", 0, true)).toBe(Word);
    expect(charClassAt("漢a-", 2, true)).toBe(Word);
    expect(charClassAt("a b", 1, true)).toBe(Blank);
    expect(charClassAt("ab", 2, false)).toBe(Blank);
    expect(charClassAt("ab", -1, false)).toBe(Blank);
    expect([Word, Hiragana, Kanji, Hangul].every(isKeywordClass)).toBe(true);
    expect([Blank, Punctuation, Emoji].some(isKeywordClass)).toBe(false);
  });

  it("words end where the script changes", () => {
    expect(words("漢字ひらがな")).toEqual(["漢字", "ひらがな"]);
    expect(words("カタカナ漢字")).toEqual(["カタカナ", "漢字"]);
    expect(words("全角ＡＢＣ１２３です")).toEqual([
      "全角",
      "ＡＢＣ１２３",
      "です",
    ]);
    expect(words("fooバーbaz_qux 日本")).toEqual([
      "foo",
      "バー",
      "baz_qux",
      "日本",
    ]);
    expect(words("漢字、。「かな」")).toEqual(["漢字", "、。「", "かな", "」"]);
    expect(words("絵文字😀😀だ👨‍👩‍👧よ")).toEqual([
      "絵文字",
      "😀😀",
      "だ",
      "👨‍👩‍👧",
      "よ",
    ]);
    expect(words("人々は東京へ")).toEqual(["人々", "は", "東京", "へ"]);
    expect(words("abc　def")).toEqual(["abc", "def"]);
    expect(words("éàü日本")).toEqual(["éàü", "日本"]);
    expect(words("foo-bar")).toEqual(["foo", "-", "bar"]);
  });
});

describe("screen cells", () => {
  it("screen columns with tabs", () => {
    expect(vcolOf("\tab", 1, 4)).toBe(4);
    expect(vcolOf("a\tb", 2, 4)).toBe(4);
    expect(colOfVcol("\tab", 2, 4)).toEqual({ col: 0, past: 0 });
    expect(colOfVcol("\tab", 5, 4)).toEqual({ col: 2, past: 0 });
    expect(colOfVcol("ab", 5, 4)).toEqual({ col: 2, past: 3 });
  });

  it("wide graphemes take two cells, a cluster one place", () => {
    expect(["a", "é", "ｶ", "́"].map(cellWidth)).toEqual([1, 1, 1, 1]);
    // Text that has a picture too, as stock Neovim counts it; asked for as one, it is one.
    expect(["©", "☀", "❤", "✔", "→", "🅰", "🅿"].map(cellWidth)).toEqual([
      1, 1, 1, 1, 1, 1, 1,
    ]);
    expect(["❤\ufe0f", "✅", "🏖", "ꀀ", "︐", "🆎"].map(cellWidth)).toEqual([
      2, 2, 2, 2, 2, 2,
    ]);
    expect(
      ["漢", "か", "カ", "한", "Ａ", "、", "😀", "👨‍👩‍👧"].map(cellWidth),
    ).toEqual(Array(8).fill(2));
    const text = "a漢😀b";
    expect([0, 1, 2, 4, 5].map((i) => vcolOf(text, i, 8))).toEqual([
      0, 1, 3, 5, 6,
    ]);
    expect([0, 1, 2, 3, 4, 5, 6].map((v) => colOfVcol(text, v, 8).col)).toEqual(
      [0, 1, 1, 2, 2, 4, 5],
    );
  });
});

describe("text helpers", () => {
  it("CTRL-A on numbers", () => {
    const nf = ["bin", "hex"];
    expect(addToNumber("x 9 y", 0, 1, nf)).toEqual({
      start: 2,
      end: 3,
      text: "10",
      cursor: 3,
    });
    expect(addToNumber("-1", 0, 1, nf)).toEqual({
      start: 0,
      end: 2,
      text: "0",
      cursor: 0,
    });
    expect(addToNumber("0xff", 1, 1, nf)).toEqual({
      start: 0,
      end: 4,
      text: "0x100",
      cursor: 4,
    });
    expect(addToNumber("0x0", 0, -1, nf)).toEqual({
      start: 0,
      end: 3,
      text: "0xffffffffffffffff",
      cursor: 17,
    });
    expect(addToNumber("0x10", 0, 1, [])).toEqual({
      start: 0,
      end: 1,
      text: "1",
      cursor: 0,
    });
    expect(addToNumber("0b11", 0, 1, nf)).toEqual({
      start: 0,
      end: 4,
      text: "0b100",
      cursor: 4,
    });
    expect(addToNumber("009", 0, 1, nf)).toEqual({
      start: 0,
      end: 3,
      text: "010",
      cursor: 2,
    });
    expect(addToNumber("a12b", 2, 1, nf)).toEqual({
      start: 1,
      end: 3,
      text: "13",
      cursor: 2,
    });
    expect(addToNumber("b", 0, 1, ["alpha"])).toEqual({
      start: 0,
      end: 1,
      text: "c",
      cursor: 0,
    });
    expect(addToNumber("abc", 0, 1, nf)).toBeUndefined();
  });

  it("rot13 and ~", () => {
    expect(rot13("Hello, World")).toBe("Uryyb, Jbeyq");
    expect(toggleCase("aBc É")).toBe("AbC é");
    // No capital of one letter: as it is.
    expect(toggleCase("Maßǰŉ")).toBe("mAßǰŉ");
    expect(toggleCase("ᾳİΣ")).toBe("ᾼiσ");
  });
});

describe("firstNonBlankIndex", () => {
  it("skips spaces and tabs alone, and keeps to the line", () => {
    expect(firstNonBlankIndex(" \t a")).toBe(3);
    // A full-width space is a character, as Vim has it.
    expect(firstNonBlankIndex(" \u3000a")).toBe(1);
    expect(firstNonBlankIndex("   ")).toBe(2);
    expect(firstNonBlankIndex("")).toBe(0);
  });
});

describe("the word under the cursor", () => {
  it("is the keyword at or after the place, else the non-blanks", () => {
    expect(keywordAt("  ab_1 c", 0)).toEqual({
      start: 2,
      end: 6,
      text: "ab_1",
      keyword: true,
    });
    expect(keywordAt("漢字かな", 2)?.text).toBe("かな");
    expect(keywordAt("  += ", 0)).toMatchObject({ text: "+=", keyword: false });
    expect(keywordAt("foo.) x", 4)?.text).toBe("x");
    expect(keywordAt("foo.)", 4)?.text).toBe(".)");
    expect(keywordAt("ab  ", 2)).toBeUndefined();
  });

  it("matches whole where its neighbours are of another class, by the same classes", () => {
    const found = (word: string, text: string) =>
      [...text.matchAll(new RegExp(wordPattern(word, true), "gu"))].map(
        (m) => m.index,
      );
    expect(found("a", "a ab a漢 ba é")).toEqual([0, 5]);
    expect(found("字", "字 漢字 字か")).toEqual([0, 5]);
    // 〆 is written as a kanji; ー goes on with the hiragana before it.
    expect(found("字", "〆字 か字")).toEqual([4]);
    expect(found("か", "かー か")).toEqual([3]);
    // A combining mark is of the letter before it.
    expect(found("e", "e\u0301 e")).toEqual([3]);
  });
});
