import { describe, expect, it } from "vitest";
import {
  diffHunks,
  lineChanges,
  mergeDiff,
  splitLines,
  type MergedLine,
} from "./lineDiff.js";

const shape = (lines: readonly MergedLine[]) =>
  lines.map(
    (l) =>
      `${l.kind === "same" ? " " : l.kind === "removed" ? "-" : "+"}${String(l.old ?? ".")}:${String(l.new ?? ".")} ${l.text}`,
  );

describe("where lines differ", () => {
  const at = (a: string, b: string) =>
    lineChanges(splitLines(a), splitLines(b)).map(
      ({ start, count, was }) =>
        `${String(start)}+${String(count)} ${was.join("|")}`,
    );

  it("is each stretch by itself: changed, added, removed", () => {
    expect(at("a\nb\nc\nd\ne\n", "a\nB\nc\nd\nx\ny\ne\n")).toEqual([
      "2+1 b",
      "5+2 ",
    ]);
    // Removed: under the line before it, above the first one.
    expect(at("a\nb\nc\n", "a\nc\n")).toEqual(["1+0 b"]);
    expect(at("a\nb\n", "b\n")).toEqual(["0+0 a"]);
    expect(at("a\n", "a\n")).toEqual([]);
    expect(at("", "a\n")).toEqual(["1+1 "]);
  });

  it("makes the new side the old one again, for any two texts", () => {
    let seed = 11;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const lines = () =>
      Array.from({ length: next() % 12 }, () => "abcd"[(next() >> 8) % 4]!);
    for (let i = 0; i < 300; i += 1) {
      const a = lines();
      const b = lines();
      const back = [...b];
      for (const { start, count, was } of [...lineChanges(a, b)].reverse())
        back.splice(count === 0 ? start : start - 1, count, ...was);
      expect(back).toEqual(a);
    }
  });

  it("is one change where the texts have next to nothing in common, and is soon found", () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `a${String(i)}`);
    const b = Array.from({ length: 20_000 }, (_, i) => `b${String(i)}`);
    const began = performance.now();
    expect(lineChanges(a, b)).toMatchObject([{ start: 1, count: 20_000 }]);
    expect(performance.now() - began).toBeLessThan(2_000);
  });
});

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
      {
        header: "@@ -1,2 +1,3 @@",
        lines: [
          "   const shifted = doubled + 1;",
          "-  return shifted;",
          "+  // Never below zero.",
          "+  return Math.max(0, shifted);",
        ],
      },
    ]);
  });

  it("split where two changes are further apart than twice the context", () => {
    const old = ["a", "1", "2", "3", "4", "5", "6", "7", "b"].join("\n");
    const now = ["A", "1", "2", "3", "4", "5", "6", "7", "B"].join("\n");
    expect(diffHunks(old, now, 3)).toEqual([
      { header: "@@ -1,4 +1,4 @@", lines: ["-a", "+A", " 1", " 2", " 3"] },
      { header: "@@ -6,4 +6,4 @@", lines: [" 5", " 6", " 7", "-b", "+B"] },
    ]);
    expect(diffHunks(old, now, 4)).toEqual([
      {
        header: "@@ -1,9 +1,9 @@",
        lines: "-a +A 1 2 3 4 5 6 7 -b +B"
          .split(" ")
          .map((line) => (/^\d/u.test(line) ? ` ${line}` : line)),
      },
    ]);
  });

  it("are the whole of what differs where that is a rewrite too large to look through", () => {
    const text = (word: string) =>
      [
        "head",
        ...Array.from({ length: 20_000 }, (_, at) => `${word} ${at}`),
      ].join("\n");
    const [hunk, ...more] = diffHunks(text("old"), text("new"));
    expect(more).toEqual([]);
    expect(hunk!.header).toBe("@@ -1,20001 +1,20001 @@");
  });

  it("an equal pair has none", () => {
    expect(diffHunks("a\nb", "a\nb")).toEqual([]);
  });
});

describe("splitLines", () => {
  it("a final line end ends the last line", () => {
    expect(splitLines("x\ny\n")).toEqual(["x", "y"]);
    expect(splitLines("x\r\ny")).toEqual(["x", "y"]);
    expect(splitLines("")).toEqual([]);
  });
});
