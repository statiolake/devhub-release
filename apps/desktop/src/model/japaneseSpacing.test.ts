import { describe, expect, it } from "vitest";
import { joined } from "./japaneseSpacing.js";

describe("the space between Japanese and what stands in it", () => {
  it.each<[readonly string[], string]>([
    [["%6 の", "未解決のレビュー"], "%6 の未解決のレビュー"],
    [["%6 の", "CI が落ちている"], "%6 の CI が落ちている"],
    [["%6 の ", " 未解決のレビュー"], "%6 の未解決のレビュー"],
    [["ログを", "Finder", "で表示"], "ログを Finder で表示"],
    [["タスク", "3", "件"], "タスク 3 件"],
    [["build-box の", "~/.devhub"], "build-box の ~/.devhub"],
    [
      ["マシン", "（build-box）", "のフォルダ"],
      "マシン（build-box）のフォルダ",
    ],
    [["DevHub", "、続き"], "DevHub、続き"],
    [["サーバー", "ログ"], "サーバーログ"],
    [["", "フォルダ", ""], "フォルダ"],
    [[], ""],
  ])("%j", (pieces, said) => {
    expect(joined(...pieces)).toBe(said);
  });
});
