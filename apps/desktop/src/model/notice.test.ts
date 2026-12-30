import { describe, expect, it } from "vitest";
import {
  because,
  copiedDetail,
  drawnLine,
  isOneLine,
  wordingIn,
} from "./notice.js";

describe("what the person is told", () => {
  it("copies what is drawn and the program's words, where there are any and it has buttons", () => {
    const said = { summary: "保存できませんでした。", technical: "EROFS" };
    expect(copiedDetail(said)).toBe("保存できませんでした。\nEROFS");
    expect(copiedDetail({ ...said, detail: "なぜか" })).toBe(
      "保存できませんでした。\nなぜか\nEROFS",
    );
    expect(copiedDetail({ summary: "x", technical: "" })).toBeUndefined();
    // One line, then one with a button.
    expect(copiedDetail({ ...said, level: "info" })).toBeUndefined();
    expect(copiedDetail({ ...said, level: "info", actions: [{}] })).toBe(
      "保存できませんでした。\nEROFS",
    );
  });

  it("is one line where it is an info with a summary alone; a level not said is an error", () => {
    expect(isOneLine({ summary: "x", level: "info" })).toBe(true);
    expect(isOneLine({ summary: "x" })).toBe(false);
    expect(isOneLine({ summary: "x", level: "info", detail: "x" })).toBe(false);
  });

  it("goes on one line with a space only after what is no Japanese sentence", () => {
    expect(drawnLine({ summary: "だめ。", detail: "なぜ" })).toBe("だめ。なぜ");
    expect(drawnLine({ summary: "だめでした", detail: "なぜ" })).toBe(
      "だめでした。なぜ",
    );
    expect(drawnLine({ summary: "No", detail: "why" })).toBe("No why");
    expect(drawnLine({ summary: "alpha の設定", detail: "なぜ" })).toBe(
      "alpha の設定 なぜ",
    );
    expect(drawnLine({ summary: "だめ。" })).toBe("だめ。");
  });

  it("is read off a wire whole or not at all", () => {
    expect(wordingIn({ summary: "x", level: "error", key: "k" })).toEqual({
      summary: "x",
      level: "error",
    });
    expect(wordingIn({ summary: "x", level: "warning" })).toBeUndefined();
    expect(wordingIn({ summary: "x", detail: 1 })).toBeUndefined();
    expect(wordingIn({ detail: "x" })).toBeUndefined();
    expect(wordingIn(null)).toBeUndefined();
  });

  it("gives the program's side of a reason only where it says more", () => {
    expect(because("x", { message: "a", shown: "a" })).toEqual({
      summary: "x",
      detail: "a",
    });
    expect(because("x", { message: "a --force", shown: "あ" })).toEqual({
      summary: "x",
      detail: "あ",
      technical: "a --force",
    });
  });
});
