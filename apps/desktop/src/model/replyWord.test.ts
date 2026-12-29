import { describe, expect, it } from "vitest";
import { onlyWordOf, openingOf, wordAmong } from "./replyWord.js";

describe("the word a reply opens with", () => {
  it.each([
    ["MET: 全部通った", { word: "MET", colon: true, rest: "全部通った" }],
    ["**NOT_YET:** 2 件", { word: "NOT_YET", colon: true, rest: "2 件" }],
    ["`ADD: 本番は聞く`", { word: "ADD", colon: true, rest: "本番は聞く" }],
    ["「NONE」。", { word: "NONE", colon: false, rest: "" }],
    ["**3**", { word: "3", colon: false, rest: "" }],
    ["METRICS: fine", { word: "METRICS", colon: true, rest: "fine" }],
  ])("reads %j", (reply, opening) => {
    expect(openingOf(reply)).toEqual(opening);
  });

  it("is none where the reply opens with something else, and not the only word where more follows", () => {
    expect(openingOf("たぶん MET")).toBeUndefined();
    expect(openingOf("")).toBeUndefined();
    expect(onlyWordOf("NONE")).toBe("NONE");
    expect(onlyWordOf("3 です")).toBeUndefined();
  });
});

describe("a verdict's word", () => {
  it("counts in whatever case, whole", () => {
    const words = ["MET", "NOT_YET"] as const;
    for (const said of ["NOT_YET", "Not_yet", "not_yet"])
      expect(wordAmong(words, said)).toBe("NOT_YET");
    expect(wordAmong(words, "METRICS")).toBeUndefined();
    expect(wordAmong(words, undefined)).toBeUndefined();
  });
});
