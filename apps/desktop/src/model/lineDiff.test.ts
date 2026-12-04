import { describe, expect, it } from "vitest";
import {
  diffHunks,
  mergeDiff,
  splitLines,
  type MergedLine,
} from "./lineDiff.js";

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
});

describe("a diff's hunks", () => {
  it("are the changed lines and their context, not the two texts whole", () => {
    expect(
      diffHunks(
        "  const shifted = doubled + 1;\n  return shifted;",
        "  const shifted = doubled + 1;\n  // Never below zero.\n  return Math.max(0, shifted);",
      ),
    ).toEqual([
      [
        "   const shifted = doubled + 1;",
        "-  return shifted;",
        "+  // Never below zero.",
        "+  return Math.max(0, shifted);",
      ],
    ]);
  });

  it("split where two changes are further apart than twice the context", () => {
    const old = ["a", "1", "2", "3", "4", "5", "6", "7", "b"].join("\n");
    const now = ["A", "1", "2", "3", "4", "5", "6", "7", "B"].join("\n");
    expect(diffHunks(old, now, 3)).toEqual([
      ["-a", "+A", " 1", " 2", " 3"],
      [" 5", " 6", " 7", "-b", "+B"],
    ]);
    expect(diffHunks(old, now, 4)).toEqual([
      ["-a", "+A", " 1", " 2", " 3", " 4", " 5", " 6", " 7", "-b", "+B"],
    ]);
  });

  it("an equal pair has none", () => {
    expect(diffHunks("a\nb", "a\nb")).toEqual([]);
  });
});
