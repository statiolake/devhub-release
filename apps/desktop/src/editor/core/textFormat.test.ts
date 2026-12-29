/**
 * The rules of 'formatoptions' (`textFormat.ts`): the comment leader, the
 * join step, where a line breaks, and `formatLines` (Vim's internal
 * formatter), with CJK text, full-width punctuation, surrogate pairs and
 * combining marks.
 */

import { describe, expect, it } from "vitest";
import {
  allowBreak,
  commentTokens,
  endsInComment,
  findBreak,
  formatLines,
  joinStep,
  leaderAt,
  type BreakRules,
  type FormatSettings,
  type JoinRules,
} from "./textFormat";

/** Neovim's default 'formatoptions' "tcqj", as the settings' defaults. */
const DEFAULTS: FormatSettings = {
  textWidth: 0,
  tabSize: 4,
  insertSpaces: true,
  tokens: ["//", "#", "%"],
  joinSpaces: false,
  joinMultibyte: "always",
  joinRemovesLeader: true,
  wrapText: true,
  wrapComments: true,
  wrapLongLines: true,
  leaderOnEnter: false,
  leaderOnOpen: false,
  formatComments: true,
  numberedLists: false,
  secondLineIndent: false,
  trailingBlank: false,
  breaks: {
    multibyte: false,
    hang: true,
    afterOneLetter: true,
    afterSingleSpacedPeriod: true,
  },
};

const settings = (
  own: Partial<Omit<FormatSettings, "breaks">> & {
    breaks?: Partial<BreakRules>;
  } = {},
): FormatSettings => ({
  ...DEFAULTS,
  ...own,
  breaks: { ...DEFAULTS.breaks, ...own.breaks },
});

const fmt = (
  lines: readonly string[],
  width: number,
  own: Parameters<typeof settings>[0] = {},
) => formatLines(lines, width, settings(own));

describe("the comment leader of a line", () => {
  it("is the language's line comment, else Vim's default leaders", () => {
    expect(commentTokens({ id: "rust", lineComment: "//" })).toEqual(["//"]);
    expect(commentTokens({ id: "plaintext" })).toEqual(["//", "#", "%"]);
  });

  it("takes the token's repeats, a `!`, and the blanks after it", () => {
    expect(leaderAt("  // a", ["//"])).toEqual({
      start: 2,
      token: "//",
      end: 5,
    });
    expect(leaderAt("/// doc", ["//"])?.token).toBe("///");
    expect(leaderAt("//! inner", ["//"])?.token).toBe("//!");
    expect(leaderAt("--- lua", ["--"])?.token).toBe("---");
    expect(leaderAt("a // b", ["//"])).toBeUndefined();
  });

  it("a line ends in a comment when a token starts it or follows a blank", () => {
    expect(endsInComment("int i;   // the index", ["//"])).toBe(true);
    expect(endsInComment("// x", ["//"])).toBe(true);
    expect(endsInComment('url = "http://x"', ["//"])).toBe(false);
  });
});

describe("the join step", () => {
  const J: JoinRules = {
    spaces: true,
    joinSpaces: false,
    multibyte: "always",
    tokens: ["//"],
  };
  const join = (a: string, b: string, rules: Partial<JoinRules> = {}) => {
    const { drop, separator } = joinStep(a, a, b, { ...J, ...rules });
    return a + separator + b.slice(drop);
  };

  it("drops the leader of a comment joined to a comment (fo-j)", () => {
    expect(join("int i;   // the index", "         // in the list")).toBe(
      "int i;   // the index in the list",
    );
    expect(join("// a", "// b", { tokens: [] })).toBe("// a // b");
    // Not when the line above is no comment.
    expect(join("a", "// b")).toBe("a // b");
    // gJ: the leader goes, its blanks stay.
    expect(join("// a", "  // b", { spaces: false })).toBe("// a b");
  });

  it("a space between multibyte characters as the setting says (fo-M, fo-B)", () => {
    expect(join("日本語の", "テキスト")).toBe("日本語の テキスト");
    expect(join("日本語の", "テキスト", { multibyte: "unless_both" })).toBe(
      "日本語のテキスト",
    );
    expect(join("日本語の", "テキスト", { multibyte: "unless_either" })).toBe(
      "日本語のテキスト",
    );
    // ASCII beside a kanji: B keeps the space, M drops it.
    expect(join("DevHub", "の設定", { multibyte: "unless_both" })).toBe(
      "DevHub の設定",
    );
    expect(join("DevHub", "の設定", { multibyte: "unless_either" })).toBe(
      "DevHubの設定",
    );
    // B: ASCII beside CJK punctuation takes none.
    expect(join("終わり。", "Next", { multibyte: "unless_both" })).toBe(
      "終わり。Next",
    );
    // A surrogate pair (𠮷, U+20BB7) and a combining mark (が as か + ゛) are
    // one character each.
    expect(join("𠮷", "a", { multibyte: "unless_either" })).toBe("𠮷a");
    expect(join("が", "x", { multibyte: "unless_either" })).toBe("がx");
    expect(join("é", "x", { multibyte: "unless_either" })).toBe("é x");
  });
});

describe("where a line breaks", () => {
  const rules: BreakRules = { ...DEFAULTS.breaks, multibyte: true };

  it("keeps the line-break prohibitions (kinsoku)", () => {
    expect(allowBreak("あ".codePointAt(0)!, "。".codePointAt(0)!)).toBe(false);
    expect(allowBreak("「".codePointAt(0)!, "あ".codePointAt(0)!)).toBe(false);
    expect(allowBreak("…".codePointAt(0)!, "…".codePointAt(0)!)).toBe(false);
    expect(allowBreak("あ".codePointAt(0)!, "い".codePointAt(0)!)).toBe(true);
  });

  it("breaks between CJK characters only with fo-m", () => {
    const line = "あいうえおかきくけこ";
    expect(findBreak(line, 9, 0, 10, 4, rules)).toEqual({ start: 5, end: 5 });
    expect(
      findBreak(line, 9, 0, 10, 4, { ...rules, multibyte: false }),
    ).toBeUndefined();
  });

  it("lets one closing punctuation hang, unless fo-]", () => {
    // あいうえお。 is 12 cells: 。 may stay on the line past 10.
    const line = "あいうえお。かきく";
    expect(findBreak(line, 8, 0, 10, 4, rules)).toEqual({ start: 6, end: 6 });
    expect(findBreak(line, 8, 0, 10, 4, { ...rules, hang: false })).toEqual({
      start: 4,
      end: 4,
    });
  });

  it("never breaks inside the leader", () => {
    expect(findBreak("// aaaaaaaaaa", 12, 3, 5, 4, rules)).toBeUndefined();
  });
});

describe("formatLines", () => {
  it("joins a paragraph and breaks it at the width, in cells", () => {
    expect(fmt(["a b c d e f"], 5)).toEqual(["a b c", "d e f"]);
    expect(fmt(["  a b", "c d e", "", "x"], 7)).toEqual([
      "  a b c",
      "  d e",
      "",
      "x",
    ]);
    expect(fmt(["# a b c", "# d"], 7)).toEqual(["# a b c", "# d"]);
    expect(fmt(["# a b c d"], 7)).toEqual(["# a b c", "# d"]);
    expect(fmt(["漢字 漢字 漢字"], 10)).toEqual(["漢字 漢字", "漢字"]);
  });

  it("without fo-q a leader is text", () => {
    expect(fmt(["# a", "# b"], 20, { formatComments: false })).toEqual([
      "# a # b",
    ]);
    expect(fmt(["# a", "# b"], 20)).toEqual(["# a b"]);
  });

  it("a change of leader or a leader alone ends a paragraph (fo-q)", () => {
    expect(fmt(["# a", "#", "# b", "// c"], 20)).toEqual([
      "# a",
      "#",
      "# b",
      "// c",
    ]);
  });

  it("CJK: joined without spaces (fo-M) and broken between characters (fo-m)", () => {
    const own = {
      joinMultibyte: "unless_either",
      breaks: { multibyte: true },
    } as const;
    expect(
      fmt(["日本語の文章を", "ここで折り返す。次の文。"], 10, own),
    ).toEqual(["日本語の文", "章をここで", "折り返す。", "次の文。"]);
    // Mixed ASCII and CJK: a break at a blank or between characters.
    expect(fmt(["DevHubの設定ファイル"], 10, own)).toEqual([
      "DevHubの設",
      "定ファイル",
    ]);
    // A surrogate pair is never split.
    expect(fmt(["𠮷𠮷𠮷𠮷𠮷𠮷"], 6, own)).toEqual(["𠮷𠮷𠮷", "𠮷𠮷𠮷"]);
  });

  it("numbered lists line up with the item's text (fo-n)", () => {
    expect(
      fmt(["1. aaa bbb ccc", "2. ddd"], 10, { numberedLists: true }),
    ).toEqual(["1. aaa bbb", "   ccc", "2. ddd"]);
    expect(fmt(["1. aaa bbb ccc", "2. ddd"], 10)).toEqual([
      "1. aaa bbb",
      "ccc 2. ddd",
    ]);
  });

  it("a dash or a bullet starts an item, whose lines line up with its text", () => {
    expect(fmt(["- aaa bbb ccc", "- ddd", "  eee"], 10)).toEqual([
      "- aaa bbb",
      "  ccc",
      "- ddd eee",
    ]);
    expect(fmt(["// - aaa bbb", "// • ccc"], 10)).toEqual([
      "// - aaa",
      "//   bbb",
      "// • ccc",
    ]);
    // Not one: no blank after it, or the leaders are text.
    expect(fmt(["-a", "-b"], 10)).toEqual(["-a -b"]);
    expect(fmt(["- a", "- b"], 10, { formatComments: false })).toEqual([
      "- a - b",
    ]);
  });

  it("the second line's indent (fo-2)", () => {
    expect(
      fmt(["    aaa bbb", "  ccc ddd"], 11, { secondLineIndent: true }),
    ).toEqual(["    aaa bbb", "  ccc ddd"]);
    expect(
      fmt(["    aaa bbb ccc", "  ddd"], 11, { secondLineIndent: true }),
    ).toEqual(["    aaa bbb", "  ccc ddd"]);
  });

  it("a trailing blank continues the paragraph (fo-w)", () => {
    expect(fmt(["aa ", "bb", "cc"], 20, { trailingBlank: true })).toEqual([
      "aa bb",
      "cc",
    ]);
    expect(fmt(["aa bb cc"], 5, { trailingBlank: true })).toEqual([
      "aa bb ",
      "cc",
    ]);
    expect(fmt(["aa bb cc"], 5)).toEqual(["aa bb", "cc"]);
  });

  it("not after a one-letter word (fo-1), not at one space after a period (fo-p)", () => {
    expect(fmt(["xx a bbb"], 6)).toEqual(["xx a", "bbb"]);
    expect(fmt(["xx a bbb"], 6, { breaks: { afterOneLetter: false } })).toEqual(
      ["xx", "a bbb"],
    );
    expect(fmt(["Mr. Feynman!  Yes"], 14)).toEqual(["Mr. Feynman!", "Yes"]);
    expect(fmt(["Surely, Mr. Feynman"], 12)).toEqual([
      "Surely, Mr.",
      "Feynman",
    ]);
    expect(
      fmt(["Surely, Mr. Feynman"], 12, {
        breaks: { afterSingleSpacedPeriod: false },
      }),
    ).toEqual(["Surely,", "Mr. Feynman"]);
  });

  it("a line of megabytes is broken in linear time", () => {
    const long = "あ".repeat(200_000);
    const started = performance.now();
    const out = fmt([long], 80, {
      joinMultibyte: "unless_either",
      breaks: { multibyte: true },
    });
    expect(out).toHaveLength(5000);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("a full-width space is text, in a list item too", () => {
    expect(fmt(["1.\u3000aa bb"], 8, { numberedLists: true })).toEqual([
      "1.\u3000aa",
      "  bb",
    ]);
  });
});
