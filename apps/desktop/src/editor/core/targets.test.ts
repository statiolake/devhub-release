import { describe, expect, it } from "vitest";
import type { OperatorTarget } from "./context";
import { StringBuffer } from "./stringBuffer";
import {
  asOneRange,
  blockBetween,
  mergeTargets,
  motionTarget,
  selectionTarget,
  targetHolds,
} from "./targets";
import type { Pos } from "./types";
import { p } from "./notation.testKit";
const lines = new StringBuffer("  foo bar\nbaz\n\tqux\nend");

describe("a motion's text, for an operator", () => {
  it("exclusive, inclusive and linewise", () => {
    expect(
      motionTarget(lines, p(1, 3), p(1, 7), "exclusive", undefined, 4),
    ).toEqual({
      type: "char",
      range: {
        startLineNumber: 1,
        startColumn: 3,
        endLineNumber: 1,
        endColumn: 7,
      },
    });
    expect(
      motionTarget(lines, p(1, 7), p(1, 3), "inclusive", undefined, 4),
    ).toEqual({
      type: "char",
      range: {
        startLineNumber: 1,
        startColumn: 3,
        endLineNumber: 1,
        endColumn: 8,
      },
    });
    expect(
      motionTarget(lines, p(2, 2), p(1, 5), "linewise", undefined, 4),
    ).toEqual({
      type: "line",
      lines: { start: 1, end: 2 },
    });
    // inclusive on a line end takes the line break
    expect(
      motionTarget(lines, p(2, 1), p(2, 4), "inclusive", undefined, 4),
    ).toMatchObject({
      range: { endLineNumber: 3, endColumn: 1 },
    });
  });

  it(":help exclusive-linewise: ending in column 1 ends on the line before, linewise from the indent", () => {
    // from inside the line: up to the end of the line before
    expect(
      motionTarget(lines, p(1, 7), p(3, 1), "exclusive", undefined, 4),
    ).toEqual({
      type: "char",
      range: {
        startLineNumber: 1,
        startColumn: 7,
        endLineNumber: 2,
        endColumn: 4,
      },
    });
    // from at or before the first non-blank: linewise
    expect(
      motionTarget(lines, p(1, 3), p(3, 1), "exclusive", undefined, 4),
    ).toEqual({
      type: "line",
      lines: { start: 1, end: 2 },
    });
    expect(
      motionTarget(lines, p(1, 1), p(3, 1), "exclusive", undefined, 4),
    ).toMatchObject({ type: "line" });
    // a forced motion keeps neither rule
    expect(
      motionTarget(lines, p(1, 3), p(3, 1), "exclusive", "v", 4),
    ).toMatchObject({
      type: "char",
      range: { endLineNumber: 3, endColumn: 2 },
    });
  });

  it("forced v V <C-v>", () => {
    expect(motionTarget(lines, p(1, 3), p(2, 2), "linewise", "v", 4)).toEqual({
      type: "char",
      range: {
        startLineNumber: 1,
        startColumn: 3,
        endLineNumber: 2,
        endColumn: 2,
      },
    });
    expect(
      motionTarget(lines, p(1, 3), p(1, 5), "inclusive", "v", 4),
    ).toMatchObject({
      range: { endColumn: 5 },
    });
    expect(motionTarget(lines, p(1, 3), p(1, 5), "exclusive", "V", 4)).toEqual({
      type: "line",
      lines: { start: 1, end: 1 },
    });
    expect(
      motionTarget(lines, p(1, 3), p(2, 2), "exclusive", "<C-v>", 4),
    ).toMatchObject({
      type: "block",
      lines: { start: 1, end: 2 },
    });
  });
});

describe("visual selections and blocks", () => {
  it("a characterwise selection is inclusive", () => {
    expect(
      selectionTarget(
        lines,
        { anchor: p(1, 5), head: p(1, 3), wantX: 0 },
        "visual",
        4,
      ),
    ).toMatchObject({
      range: { startColumn: 3, endColumn: 6 },
    });
  });

  it("a block is a range per line, in screen cells", () => {
    const block = blockBetween(lines, p(1, 3), p(3, 2), 4);
    expect(block).toMatchObject({ type: "block", lines: { start: 1, end: 3 } });
    if (block.type !== "block") throw new Error("not a block");
    // cells 2..4: "foo" on line 1, "z" past "ba" on line 2, the tab (cells 0-3) and "q" on line 3
    expect(block.ranges.map((r) => [r.startColumn, r.endColumn])).toEqual([
      [3, 6],
      [3, 4],
      [1, 3],
    ]);
  });
});

describe("merging targets", () => {
  const char = (cursor: number, from: number, to: number): OperatorTarget => ({
    type: "char",
    range: {
      startLineNumber: 1,
      startColumn: from,
      endLineNumber: 1,
      endColumn: to,
    },
    cursor,
    start: { lineNumber: 1, column: from },
  });
  const line = (
    cursor: number,
    startLine: number,
    endLine: number,
  ): OperatorTarget => ({
    type: "line",
    lines: { start: startLine, end: endLine },
    cursor,
    start: { lineNumber: startLine, column: 1 },
  });

  it("merges overlapping targets, keeps touching ones apart, sorts", () => {
    expect(mergeTargets([char(1, 5, 9), char(0, 1, 6)])).toEqual([
      { ...char(0, 1, 9) },
    ]);
    expect(mergeTargets([char(1, 4, 6), char(0, 1, 4)])).toEqual([
      char(0, 1, 4),
      char(1, 4, 6),
    ]);
    expect(mergeTargets([line(1, 3, 4), line(0, 1, 3)])).toEqual([
      line(0, 1, 4),
    ]);
  });

  it("merges blocks whose columns overlap on a line, keeps side-by-side ones apart", () => {
    const block = (
      cursor: number,
      startLine: number,
      endLine: number,
      from: number,
      to: number,
    ): OperatorTarget => {
      const ranges = [];
      for (let l = startLine; l <= endLine; l++)
        ranges.push({
          startLineNumber: l,
          startColumn: from,
          endLineNumber: l,
          endColumn: to,
        });
      return {
        type: "block",
        lines: { start: startLine, end: endLine },
        ranges,
        toEol: false,
        cursor,
        start: { lineNumber: startLine, column: from },
      };
    };
    expect(mergeTargets([block(1, 4, 4, 1, 3), block(0, 3, 4, 1, 3)])).toEqual([
      block(0, 3, 4, 1, 3),
    ]);
    expect(mergeTargets([block(0, 1, 2, 1, 3), block(1, 2, 3, 2, 4)])).toEqual([
      {
        ...block(0, 1, 3, 1, 4),
        ranges: [
          {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 3,
          },
          {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 2,
            endColumn: 4,
          },
          {
            startLineNumber: 3,
            startColumn: 2,
            endLineNumber: 3,
            endColumn: 4,
          },
        ],
      },
    ]);
    expect(mergeTargets([block(1, 1, 2, 3, 5), block(0, 1, 2, 1, 3)])).toEqual([
      block(0, 1, 2, 1, 3),
      block(1, 1, 2, 3, 5),
    ]);
  });

  it("merges what overlaps whole lines into them", () => {
    expect(mergeTargets([char(1, 3, 6), line(0, 1, 1)])).toEqual([
      line(0, 1, 1),
    ]);
    expect(mergeTargets([char(0, 1, 4), line(1, 1, 2)])).toEqual([
      line(0, 1, 2),
    ]);
  });
});

describe("a selection, as one range and by what is in it", () => {
  const selected = (
    mode: "visual" | "visualLine" | "visualBlock",
    anchor: Pos,
    head: Pos,
  ) => selectionTarget(lines, { anchor, head, wantX: 0 }, mode, 4);

  it("ends after its last character, and whole lines at the last one's end", () => {
    expect(
      asOneRange(lines, selected("visual", p(1, 5), p(1, 3))),
    ).toMatchObject({ startColumn: 3, endColumn: 6 });
    expect(asOneRange(lines, selected("visualLine", p(1, 5), p(2, 1)))).toEqual(
      {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 2,
        endColumn: 4,
      },
    );
  });

  it("holds the lines of whole lines, and only its columns otherwise", () => {
    const whole = selected("visualLine", p(1, 5), p(1, 5));
    expect(targetHolds(whole, p(1, 1))).toBe(true);
    expect(targetHolds(whole, p(2, 1))).toBe(false);
    const word = selected("visual", p(1, 3), p(1, 5));
    expect(targetHolds(word, p(1, 5))).toBe(true);
    expect(targetHolds(word, p(1, 6))).toBe(false);
    const block = selected("visualBlock", p(1, 3), p(2, 3));
    expect(targetHolds(block, p(2, 1))).toBe(false);
    expect(targetHolds(block, p(2, 3))).toBe(true);
  });
});
