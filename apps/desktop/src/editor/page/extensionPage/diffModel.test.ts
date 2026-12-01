import { describe, expect, it } from "vitest";
import {
  bothNumbers,
  codeText,
  mergeDiff,
  numberWidth,
  splitLines,
  viewLineOf,
  type MergedLine,
} from "./diffModel";

const shape = (lines: readonly MergedLine[]) =>
  lines.map(
    (l) =>
      `${l.kind === "same" ? " " : l.kind === "removed" ? "-" : "+"}${String(l.old ?? ".")}:${String(l.new ?? ".")} ${l.text}`,
  );

describe("the merged lines of a diff", () => {
  it("keeps the order, removed before added, with both numbers", () => {
    expect(shape(mergeDiff("a\nb\nc\nd\n", "a\nB\nc\nd\ne\n"))).toEqual([
      " 1:1 a",
      "-2:. b",
      "+.:2 B",
      " 3:3 c",
      " 4:4 d",
      "+.:5 e",
    ]);
  });

  it("finds the shortest script inside a change", () => {
    expect(shape(mergeDiff("x\na\nb\nc\ny", "x\nb\nc\nd\ny"))).toEqual([
      " 1:1 x",
      "-2:. a",
      " 3:2 b",
      " 4:3 c",
      "+.:4 d",
      " 5:5 y",
    ]);
  });

  it("gives back both sides, for any two texts", () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const text = () =>
      Array.from({ length: next() % 12 }, () => "abc"[next() % 3]).join("\n");
    for (let i = 0; i < 300; i += 1) {
      const a = text();
      const b = text();
      const lines = mergeDiff(a, b);
      expect(
        lines.filter((l) => l.kind !== "added").map((l) => l.text),
      ).toEqual(splitLines(a));
      expect(
        lines.filter((l) => l.kind !== "removed").map((l) => l.text),
      ).toEqual(splitLines(b));
      expect(
        lines.flatMap((l) => (l.old === undefined ? [] : [l.old])),
      ).toEqual(splitLines(a).map((_, j) => j + 1));
    }
  });

  it("an empty old side is all added, an empty new side all removed", () => {
    expect(shape(mergeDiff("", "a\nb\n"))).toEqual(["+.:1 a", "+.:2 b"]);
    expect(shape(mergeDiff("a\nb", ""))).toEqual(["-1:. a", "-2:. b"]);
    expect(mergeDiff("", "")).toEqual([]);
  });

  it("a last line ending is not a line, CRLF is a line ending", () => {
    expect(splitLines("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(shape(mergeDiff("a\r\nb\r\n", "a\nb"))).toEqual([
      " 1:1 a",
      " 2:2 b",
    ]);
  });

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
  });
});
