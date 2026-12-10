import { describe, expect, it } from "vitest";
import { feedbackOf, NOTHING, plainText, unsavedAnswers } from "./feedback";

describe("where an error a command said goes", () => {
  it("a key that cannot do anything does nothing: no match, no mark, the change list's end", () => {
    for (const text of [
      "E486: 見つかりません: zzz",
      "E385: 末尾まで検索しましたが見つかりません: zzz",
      "E35: 以前の検索パターンがありません",
      "E20: マークが設定されていません",
      "E663: 変更リストの末尾",
      "E490: 折りたたみがありません",
      "割込まれました",
    ])
      expect(feedbackOf(text, "keys")).toEqual({ kind: "none" });
    // a search line that finds nothing: its field said 0/0 already
    expect(feedbackOf("E486: 見つかりません: zzz", "/")).toEqual({
      kind: "none",
    });
  });

  it("a command line that failed says why at the line, without Vim's code", () => {
    expect(feedbackOf("E492: そのコマンドはありません: frob", ":")).toEqual({
      kind: "line",
      text: "そのコマンドはありません: frob",
    });
    // a `:` line says even what a key would not: it was typed to do it
    expect(feedbackOf("E486: 見つかりません: x", ":")).toEqual({
      kind: "line",
      text: "見つかりません: x",
    });
    expect(
      feedbackOf("E383: 検索パターンが正しくありません: ( (x)", "/"),
    ).toEqual({
      kind: "line",
      text: "検索パターンが正しくありません: ( (x)",
    });
  });

  it("a key that cannot do what it asks says so at the cursor", () => {
    expect(
      feedbackOf(
        "E: rust の言語サーバーはどれもホバーを提供していません",
        "keys",
      ),
    ).toEqual({
      kind: "cursor",
      text: "rust の言語サーバーはどれもホバーを提供していません",
    });
  });

  it("a close that would lose changes asks, from a line or a key", () => {
    for (const origin of [":", "keys"] as const)
      expect(
        feedbackOf(
          'E37: 保存していない変更があります  E162: バッファ "a.txt" に保存していない変更があります',
          origin,
        ),
      ).toEqual({
        kind: "unsaved",
        text: '保存していない変更があります バッファ "a.txt" に保存していない変更があります',
      });
  });

  it("every class-1 entry is a Vim code with what it is", () => {
    for (const [code, what] of NOTHING) {
      expect(code).toMatch(/^E\d+$/u);
      expect(what).not.toBe("");
    }
  });
});

describe("plainText", () => {
  it("drops Vim's codes, keeps the words", () => {
    expect(plainText("E488: 余分な文字があります: x")).toBe(
      "余分な文字があります: x",
    );
    expect(plainText("E: ここでは言語サーバーを待てません")).toBe(
      "ここでは言語サーバーを待てません",
    );
    expect(plainText("W12: 警告")).toBe("警告");
    expect(plainText("words alone")).toBe("words alone");
  });
});

describe("unsavedAnswers", () => {
  it("writes first, or does it with !", () => {
    expect(unsavedAnswers("q")).toEqual({ save: "w | q", discard: "q!" });
    expect(unsavedAnswers("qa")).toEqual({ save: "wa | qa", discard: "qa!" });
    expect(unsavedAnswers("bd 3")).toEqual({
      save: "w | bd 3",
      discard: "bd! 3",
    });
    expect(unsavedAnswers("e")).toEqual({ save: "w | e", discard: "e!" });
  });
});
