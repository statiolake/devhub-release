import { describe, expect, it } from "vitest";
import { mergeDiff } from "../../../model/lineDiff";
import { bothNumbers, codeText, numberWidth, viewLineOf } from "./diffModel";

describe("a merged diff's gutter and lines", () => {
  it("finds a part's line on a side, a removed line's on the old side alone", () => {
    const lines = mergeDiff("a\nb\nc\n", "a\nc\nd\n");
    expect(viewLineOf(lines, 2, "old")).toBe(2);
    expect(viewLineOf(lines, 2, "new")).toBe(3);
    expect(viewLineOf(lines, 3, "new")).toBe(4);
    expect(viewLineOf(lines, 9, "new")).toBeUndefined();
  });

  it("labels the gutter with both numbers", () => {
    const lines = mergeDiff("a\n".repeat(10), `${"a\n".repeat(10)}b\n`);
    const width = numberWidth(lines);
    expect(width).toBe(2);
    expect(bothNumbers(lines[0], width)).toBe(" 1  1");
    expect(bothNumbers(lines[10], width)).toBe("   11");
  });
});

describe("a codeView's text", () => {
  it("is all of it, or the range with its first line's number", () => {
    expect(codeText("a\nb\nc\nd", undefined)).toEqual({
      text: "a\nb\nc\nd",
      first: 1,
    });
    expect(codeText("a\nb\nc\nd\n", { from: 2, to: 3 })).toEqual({
      text: "b\nc",
      first: 2,
    });
    expect(codeText("a\nb", { from: 2, to: 9 })).toEqual({
      text: "b",
      first: 2,
    });
    expect(codeText("", { from: 2, to: 9 })).toEqual({ text: "", first: 1 });
  });
});
