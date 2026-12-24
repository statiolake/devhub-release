/**
 * What an operator acts on (`docs/editor.md` "Multiple cursors"): the text
 * a motion moves over, a visual selection, a doubled operator's lines; and
 * overlapping targets of several cursors merged.
 *
 * A motion's text follows `:help exclusive`, `:help inclusive`,
 * `:help linewise`, the forced motions of `:help o_v` and the two rules of
 * `:help exclusive-linewise`: an exclusive motion that ends in column 1 of
 * a later line ends at the end of the line before instead, and is linewise
 * when it also started at or before the first non-blank of its line (`d}`
 * from the start of a paragraph). A forced motion keeps neither rule.
 *
 * Blocks are measured in screen cells (`text.ts`: tabs to the tab size,
 * wide characters two), the monospace reading; the visual block feature
 * (`actions/visualBlock.ts`) builds its own from the view where it needs pixels.
 */

import type { Lines } from "./buffer";
import type {
  ChangeContext,
  EditRef,
  MotionType,
  OperatorTarget,
  TypedRange,
} from "./context";
import { tabstop } from "./options/indent";
import type { Forced } from "./parser";
import {
  cellsAt,
  colOfVcol,
  nextGrapheme,
  previousGrapheme,
  vcolOf,
  indentOf,
  firstNonBlankIndex,
} from "./text";
import {
  comparePos,
  rangeEnd,
  rangeStart,
  type Pos,
  type Range,
  type TextEdit,
  type Cursor,
  type VisualMode,
  range,
  order,
  isVisual,
} from "./types";

/** The place of `lineNumber`'s first non-blank (`firstNonBlankIndex`). */
export function firstNonBlankOf(lines: Lines, lineNumber: number): Pos {
  return {
    lineNumber,
    column: firstNonBlankIndex(lines.getLineContent(lineNumber)) + 1,
  };
}

/** The position after the grapheme at `p`: past the line end it is the next line's start. */
export function afterGrapheme(lines: Lines, p: Pos): Pos {
  const text = lines.getLineContent(p.lineNumber);
  if (p.column - 1 < text.length) {
    return {
      lineNumber: p.lineNumber,
      column: nextGrapheme(text, p.column - 1) + 1,
    };
  }
  if (p.lineNumber < lines.getLineCount())
    return { lineNumber: p.lineNumber + 1, column: 1 };
  return p;
}

/** The last line a range covers: one that ends at a line's start leaves that line out. */
export function lastLineOf(start: Pos, end: Pos): number {
  return end.column === 1 && end.lineNumber > start.lineNumber
    ? end.lineNumber - 1
    : end.lineNumber;
}

/** The last position the text `start`..`end` covers: a character, or the end of a line whose break it takes. */
export function lastCovered(lines: Lines, start: Pos, end: Pos): Pos {
  if (comparePos(end, start) <= 0) return start;
  const lineNumber = lastLineOf(start, end);
  const text = lines.getLineContent(lineNumber);
  return {
    lineNumber,
    column:
      lineNumber < end.lineNumber
        ? text.length + 1
        : previousGrapheme(text, end.column - 1) + 1,
  };
}

function char(start: Pos, end: Pos): TypedRange {
  return {
    type: "char",
    range: range(start, end),
  };
}

/** The cells the character at `p` takes on screen (one past a line's end), `end` exclusive. */
export function cellSpan(
  lines: Lines,
  p: Pos,
  tabSize: number,
): { start: number; end: number } {
  const text = lines.getLineContent(p.lineNumber);
  const start = vcolOf(text, p.column - 1, tabSize);
  const g =
    p.column - 1 < text.length
      ? text.slice(p.column - 1, nextGrapheme(text, p.column - 1))
      : undefined;
  const width = g === undefined ? 1 : cellsAt(g, start, tabSize);
  return { start, end: start + width };
}

/** The block between two corners, in screen cells. */
export function blockBetween(
  lines: Lines,
  a: Pos,
  b: Pos,
  tabSize: number,
  toEol = false,
): TypedRange {
  const sa = cellSpan(lines, a, tabSize);
  const sb = cellSpan(lines, b, tabSize);
  return blockOfCells(
    lines,
    Math.min(a.lineNumber, b.lineNumber),
    Math.max(a.lineNumber, b.lineNumber),
    Math.min(sa.start, sb.start),
    Math.max(sa.end, sb.end),
    tabSize,
    toEol,
  );
}

/** The block of the cells `left`..`right` (exclusive) on lines `startLine`..`endLine`. */
export function blockOfCells(
  lines: Lines,
  startLine: number,
  endLine: number,
  left: number,
  right: number,
  tabSize: number,
  toEol = false,
): TypedRange {
  const ranges: Range[] = [];
  for (let line = startLine; line <= endLine; line++) {
    const text = lines.getLineContent(line);
    const from = colOfVcol(text, left, tabSize);
    let to: number;
    if (toEol) to = text.length;
    else {
      const last = colOfVcol(text, right - 1, tabSize);
      to = last.past > 0 ? text.length : nextGrapheme(text, last.col);
    }
    const start = from.past > 0 ? text.length : from.col;
    ranges.push({
      startLineNumber: line,
      startColumn: start + 1,
      endLineNumber: line,
      endColumn: Math.max(start, to) + 1,
    });
  }
  return { type: "block", startLine, endLine, ranges, toEol };
}

/** The text a motion from `from` to `to` moves over, for an operator. */
export function motionTarget(
  lines: Lines,
  from: Pos,
  to: Pos,
  type: MotionType,
  forced: Forced | undefined,
  tabSize: number,
  noExclusiveAdjust = false,
): TypedRange {
  const [start, end] = order(from, to);
  if (forced === "V")
    return {
      type: "line",
      startLine: start.lineNumber,
      endLine: end.lineNumber,
    };
  if (forced === "<C-v>") return blockBetween(lines, from, to, tabSize);
  let kind = type;
  if (forced === "v") {
    kind =
      type === "linewise"
        ? "exclusive"
        : type === "exclusive"
          ? "inclusive"
          : "exclusive";
  }
  if (kind === "linewise") {
    return {
      type: "line",
      startLine: start.lineNumber,
      endLine: end.lineNumber,
    };
  }
  if (kind === "inclusive") {
    // An empty line has no character to take, and its end is not one.
    const empty = lines.getLineContent(end.lineNumber) === "";
    return char(start, empty ? end : afterGrapheme(lines, end));
  }
  if (
    forced === undefined &&
    !noExclusiveAdjust &&
    end.column === 1 &&
    end.lineNumber > start.lineNumber
  ) {
    const previous = end.lineNumber - 1;
    const startText = lines.getLineContent(start.lineNumber);
    if (start.column <= indentOf(startText).length + 1) {
      return { type: "line", startLine: start.lineNumber, endLine: previous };
    }
    return char(start, {
      lineNumber: previous,
      column: lines.getLineContent(previous).length + 1,
    });
  }
  return char(start, end);
}

/** `cursor`'s visual selection as a target, by the visual mode (inclusive ends; a block to every line's end after `$`). */
export function selectionTarget(
  lines: Lines,
  { anchor, head, wantX }: Cursor,
  mode: VisualMode,
  tabSize: number,
): TypedRange {
  const [start, end] = order(anchor, head);
  if (mode === "visualLine") {
    return {
      type: "line",
      startLine: start.lineNumber,
      endLine: end.lineNumber,
    };
  }
  if (mode === "visualBlock")
    return blockBetween(lines, anchor, head, tabSize, wantX === "eol");
  return char(start, afterGrapheme(lines, end));
}

/** What the primary's visual selection covers; `undefined` outside visual mode. */
export function primarySelection(
  ctx: Pick<ChangeContext, "buffer" | "cursors" | "mode" | "option">,
): TypedRange | undefined {
  if (!isVisual(ctx.mode)) return undefined;
  const cursor = ctx.cursors.cursors[ctx.cursors.primary];
  return selectionTarget(ctx.buffer, cursor, ctx.mode, ctx.option(tabstop));
}

function overlap(a: OperatorTarget, b: OperatorTarget): boolean {
  const lineA =
    a.type === "char"
      ? [a.range.startLineNumber, a.range.endLineNumber]
      : [a.startLine, a.endLine];
  const lineB =
    b.type === "char"
      ? [b.range.startLineNumber, b.range.endLineNumber]
      : [b.startLine, b.endLine];
  if (a.type === "char" && b.type === "char") {
    return (
      comparePos(rangeStart(b.range), rangeEnd(a.range)) < 0 &&
      comparePos(rangeStart(a.range), rangeEnd(b.range)) < 0
    );
  }
  if (a.type === "block" && b.type === "block") {
    // Blocks overlap where, on a line of both, their columns do: two side
    // by side on the same lines stay apart.
    return a.ranges.some((ra) =>
      b.ranges.some(
        (rb) =>
          ra.startLineNumber === rb.startLineNumber &&
          rb.startColumn < ra.endColumn &&
          ra.startColumn < rb.endColumn,
      ),
    );
  }
  return lineB[0] <= lineA[1] && lineA[0] <= lineB[1];
}

/** The first and last line a target covers (a characterwise one ending at a line's start leaves that line out). */
export function linesOf(target: OperatorTarget): [number, number] {
  if (target.type !== "char") return [target.startLine, target.endLine];
  const start = rangeStart(target.range);
  return [start.lineNumber, lastLineOf(start, rangeEnd(target.range))];
}

/**
 * The edit that puts `put` in the place of the lines `first`..`last`, with
 * the line breaks that go with them: no `put` removes the lines, and
 * `last` one before `first` puts them in before `first` (after the last
 * line: `first` one past it).
 *
 * The last line has no line break after it, so an edit that reaches it
 * begins at the end of the line before; every other one is from line start
 * to line start, and leaves what is on the lines around it alone.
 */
export function linesEdit(
  lines: Lines,
  first: number,
  last: number,
  put: readonly string[],
): TextEdit {
  const count = lines.getLineCount();
  const endOf = (line: number) => lines.getLineContent(line).length + 1;
  if (last < count)
    return {
      range: {
        startLineNumber: first,
        startColumn: 1,
        endLineNumber: last + 1,
        endColumn: 1,
      },
      text: put.map((line) => `${line}\n`).join(""),
    };
  const whole = first === 1;
  return {
    range: {
      startLineNumber: whole ? 1 : first - 1,
      startColumn: whole ? 1 : endOf(first - 1),
      endLineNumber: count,
      endColumn: endOf(count),
    },
    text: whole ? put.join("\n") : put.map((line) => `\n${line}`).join(""),
  };
}

/** `linesEdit`, made. */
export function editLines(
  ctx: Pick<ChangeContext, "buffer" | "edit">,
  first: number,
  last: number,
  put: readonly string[],
): EditRef {
  const { range, text } = linesEdit(ctx.buffer, first, last, put);
  return ctx.edit(range, text);
}

/** Where a target's text begins (a block's: its first line's part). */
export function startOf(t: TypedRange): Pos {
  if (t.type === "char") return rangeStart(t.range);
  if (t.type === "block") return rangeStart(t.ranges[0]);
  return { lineNumber: t.startLine, column: 1 };
}

/** Where a target's text ends, exclusive (a block's: its last line's part; whole lines': the end of the last). */
export function endOf(lines: Lines, t: TypedRange): Pos {
  if (t.type === "char") return rangeEnd(t.range);
  if (t.type === "block") return rangeEnd(t.ranges[t.ranges.length - 1]);
  return {
    lineNumber: t.endLine,
    column: lines.getLineContent(t.endLine).length + 1,
  };
}

/** Two overlapping blocks as one: every line of either, on a line of both the columns of both. */
function mergeBlocks(
  a: Extract<OperatorTarget, { type: "block" }>,
  b: Extract<OperatorTarget, { type: "block" }>,
): OperatorTarget {
  const startLine = Math.min(a.startLine, b.startLine);
  const endLine = Math.max(a.endLine, b.endLine);
  const ranges: Range[] = [];
  for (let line = startLine; line <= endLine; line++) {
    const here = [...a.ranges, ...b.ranges].filter(
      (r) => r.startLineNumber === line,
    );
    if (here.length === 0) {
      throw new Error(`targets: merged blocks leave line ${String(line)} out`);
    }
    ranges.push({
      startLineNumber: line,
      startColumn: Math.min(...here.map((r) => r.startColumn)),
      endLineNumber: line,
      endColumn: Math.max(...here.map((r) => r.endColumn)),
    });
  }
  return {
    ...a,
    startLine,
    endLine,
    ranges,
    start: rangeStart(ranges[0]),
    toEol: a.toEol || b.toEol,
  };
}

/**
 * Targets sorted by start, overlapping ones merged into one (it keeps the
 * first one's cursor and motion). Targets only touching stay apart; blocks
 * overlap only where their columns do on a line of both (`.` of a block
 * change with the cursors a block insert left), and merge line by line. Two
 * overlapping targets of different types are a bug in what made them and
 * throw.
 */
export function mergeTargets(
  targets: readonly OperatorTarget[],
): OperatorTarget[] {
  const sorted = [...targets].sort(
    (a, b) => comparePos(startOf(a), startOf(b)) || a.cursor - b.cursor,
  );
  const out: OperatorTarget[] = [];
  for (const t of sorted) {
    const last = out.at(-1);
    if (!last || !overlap(last, t)) {
      out.push(t);
      continue;
    }
    if (last.type === "block" && t.type === "block") {
      out[out.length - 1] = mergeBlocks(last, t);
      continue;
    }
    if (last.type !== t.type) {
      throw new Error(
        `targets: a ${last.type} target and a ${t.type} target overlap; only targets of one type merge`,
      );
    }
    if (last.type === "char" && t.type === "char") {
      const end =
        comparePos(rangeEnd(t.range), rangeEnd(last.range)) > 0
          ? rangeEnd(t.range)
          : rangeEnd(last.range);
      out[out.length - 1] = {
        ...last,
        range: {
          ...last.range,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        },
      };
    } else if (last.type === "line" && t.type === "line") {
      out[out.length - 1] = {
        ...last,
        endLine: Math.max(last.endLine, t.endLine),
      };
    }
  }
  return out;
}

/**
 * The text of a target as a register keeps it: its lines (`RegisterValue`'s
 * form). A characterwise one is split at its line ends; a linewise one is its
 * lines; a block is each line's range.
 */
export function targetText(
  lines: Lines & { getValueInRange(r: Range): string },
  target: TypedRange,
): string[] {
  if (target.type === "char")
    return lines.getValueInRange(target.range).split(/\r\n|\n/u);
  if (target.type === "block")
    return target.ranges.map((r) => lines.getValueInRange(r));
  const out: string[] = [];
  for (let l = target.startLine; l <= target.endLine; l++)
    out.push(lines.getLineContent(l));
  return out;
}
