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

import { linesSelected, spanHas, type LineSpan } from "./lineSpans";
import { rangeInLine } from "../../model/rangeInLine";
import {
  linesOf as textLines,
  lineEnd,
  type Lines,
  type TextBuffer,
} from "./buffer";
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
  graphemeAt,
  nextGrapheme,
  previousGrapheme,
  vcolOf,
  isInIndent,
  firstNonBlankIndex,
} from "./text";
import {
  primaryOf,
  comparePos,
  isEmptyRange,
  rangeEnd,
  rangesOverlap,
  rangeStart,
  type Pos,
  type Range,
  type TextEdit,
  type Cursor,
  type VisualMode,
  type RegisterValue,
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

/** The position of the grapheme before `p`: at column 1 it is the end of the line before. */
export function beforeGrapheme(lines: Lines, p: Pos): Pos {
  if (p.column > 1) {
    const text = lines.getLineContent(p.lineNumber);
    return {
      lineNumber: p.lineNumber,
      column: previousGrapheme(text, p.column - 1) + 1,
    };
  }
  return p.lineNumber === 1 ? p : lineEnd(lines, p.lineNumber - 1);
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

/** The text from `start` to `end`, exclusive. */
export function charRange(start: Pos, end: Pos): TypedRange {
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
  const g = graphemeAt(text, p.column - 1);
  const width = g === "" ? 1 : cellsAt(g, start, tabSize);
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
    linesSelected({ anchor: a, head: b }),
    Math.min(sa.start, sb.start),
    Math.max(sa.end, sb.end),
    tabSize,
    toEol,
  );
}

/** The block of the cells `left`..`right` (exclusive) on the lines of `span`. */
export function blockOfCells(
  lines: Lines,
  span: LineSpan,
  left: number,
  right: number,
  tabSize: number,
  toEol = false,
): TypedRange {
  const ranges: Range[] = [];
  for (let line = span.start; line <= span.end; line++) {
    const text = lines.getLineContent(line);
    const from = colOfVcol(text, left, tabSize);
    let to: number;
    if (toEol) to = text.length;
    else {
      const last = colOfVcol(text, right - 1, tabSize);
      to = last.past > 0 ? text.length : nextGrapheme(text, last.col);
    }
    const start = from.past > 0 ? text.length : from.col;
    ranges.push(rangeInLine(line, start + 1, Math.max(start, to) + 1));
  }
  return { type: "block", lines: span, ranges, toEol };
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
  if (forced === "V") return wholeLinesOf(start, end);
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
    return wholeLinesOf(start, end);
  }
  if (kind === "inclusive") {
    // An empty line has no character to take, and its end is not one.
    const empty = lines.getLineContent(end.lineNumber) === "";
    return charRange(start, empty ? end : afterGrapheme(lines, end));
  }
  if (
    forced === undefined &&
    !noExclusiveAdjust &&
    lastLineOf(start, end) < end.lineNumber
  ) {
    const previous = lastLineOf(start, end);
    const startText = lines.getLineContent(start.lineNumber);
    if (isInIndent(startText, start.column)) {
      return {
        type: "line",
        lines: { start: start.lineNumber, end: previous },
      };
    }
    return charRange(start, lineEnd(lines, previous));
  }
  return charRange(start, end);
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
    return wholeLinesOf(start, end);
  }
  if (mode === "visualBlock")
    return blockBetween(lines, anchor, head, tabSize, wantX === "eol");
  return charRange(start, afterGrapheme(lines, end));
}

/**
 * Where a selection starts, for the cursor of what ends it (an operator,
 * `:`): a block's top left, whole lines at column 1, but at the cursor when
 * it went up over them (`VkU`), as in Vim.
 */
export function selectionStart(
  lines: Lines,
  cursor: Cursor,
  mode: VisualMode,
  tabSize: number,
): Pos {
  const { anchor, head } = cursor;
  if (mode === "visualBlock")
    return startOf(selectionTarget(lines, cursor, mode, tabSize));
  const [start] = order(anchor, head);
  return mode === "visualLine" && head.lineNumber >= anchor.lineNumber
    ? { lineNumber: start.lineNumber, column: 1 }
    : start;
}

/** What the primary's visual selection covers; `undefined` outside visual mode. */
export function primarySelection(
  ctx: Pick<ChangeContext, "buffer" | "cursors" | "mode" | "option">,
): TypedRange | undefined {
  if (!isVisual(ctx.mode)) return undefined;
  const cursor = primaryOf(ctx.cursors);
  return selectionTarget(ctx.buffer, cursor, ctx.mode, ctx.option(tabstop));
}

function overlap(a: OperatorTarget, b: OperatorTarget): boolean {
  const [lineA, lineB] = [a, b].map((one) =>
    one.type === "char"
      ? { start: one.range.startLineNumber, end: one.range.endLineNumber }
      : one.lines,
  );
  if (a.type === "char" && b.type === "char") {
    return rangesOverlap(a.range, b.range);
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
  return lineB.start <= lineA.end && lineA.start <= lineB.end;
}

/** The text of the lines `span`. */
export function linesBetween(lines: Lines, span: LineSpan): string[] {
  const out: string[] = [];
  for (let l = span.start; l <= span.end; l++)
    out.push(lines.getLineContent(l));
  return out;
}

/** The lines a target covers (a characterwise one ending at a line's start leaves that line out). */
export function linesOf(target: OperatorTarget): LineSpan {
  if (target.type !== "char") return target.lines;
  const start = rangeStart(target.range);
  return {
    start: start.lineNumber,
    end: lastLineOf(start, rangeEnd(target.range)),
  };
}

/**
 * Where lines are put: in the place of the `count` lines from `start` on;
 * with no line there (`count` 0), before `start` (after the last line:
 * `start` one past it). A `LineSpan` always has a line.
 */
interface LinesPlace {
  readonly start: number;
  readonly count: number;
}

/**
 * The edit that puts the lines `put` at `place`, with the line breaks that
 * go with them: no `put` removes the lines there.
 *
 * The last line has no line break after it, so an edit that reaches it
 * begins at the end of the line before; every other one is from line start
 * to line start, and leaves what is on the lines around it alone.
 */
export function linesEdit(
  lines: Lines,
  { start, count }: LinesPlace,
  put: readonly string[],
): TextEdit {
  const last = lines.getLineCount();
  /** The first line after the place. */
  const next = start + count;
  const endOf = (line: number) => lineEnd(lines, line).column;
  if (next <= last)
    return {
      range: {
        startLineNumber: start,
        startColumn: 1,
        endLineNumber: next,
        endColumn: 1,
      },
      text: put.map((line) => `${line}\n`).join(""),
    };
  const whole = start === 1;
  return {
    range: {
      startLineNumber: whole ? 1 : start - 1,
      startColumn: whole ? 1 : endOf(start - 1),
      endLineNumber: last,
      endColumn: endOf(last),
    },
    text: whole ? put.join("\n") : put.map((line) => `\n${line}`).join(""),
  };
}

type LinesEditor = Pick<ChangeContext, "buffer" | "edit">;

function editLines(
  ctx: LinesEditor,
  place: LinesPlace,
  put: readonly string[],
): EditRef {
  const { range, text } = linesEdit(ctx.buffer, place, put);
  return ctx.edit(range, text, {
    first: range.startLineNumber < place.start ? 1 : 0,
    count: put.length,
  });
}

/** The lines `put` in the place of the lines `span`; none removes them. */
export const replaceLines = (
  ctx: LinesEditor,
  { start, end }: LineSpan,
  put: readonly string[],
): EditRef => editLines(ctx, { start, count: end - start + 1 }, put);

/** The lines `put` before line `before`, one past the last to put them after it. */
export const insertLines = (
  ctx: LinesEditor,
  before: number,
  put: readonly string[],
): EditRef => editLines(ctx, { start: before, count: 0 }, put);

/** Where a target's text begins (a block's: its first line's part). */
export function startOf(t: TypedRange): Pos {
  if (t.type === "char") return rangeStart(t.range);
  if (t.type === "block") return rangeStart(t.ranges[0]);
  return { lineNumber: t.lines.start, column: 1 };
}

/** Where a target's text ends, exclusive (a block's: its last line's part; whole lines': the end of the last). */
export function endOf(lines: Lines, t: TypedRange): Pos {
  if (t.type === "char") return rangeEnd(t.range);
  if (t.type === "block") return rangeEnd(t.ranges[t.ranges.length - 1]);
  return lineEnd(lines, t.lines.end);
}

/**
 * A block's parts on the lines that reach it, where `c` and `I` type. A
 * line that ends before its left edge, or at it, is left out: but not the
 * first, and not an empty one when the edge is the lines' own start.
 */
export function reachedBy(
  block: Extract<TypedRange, { type: "block" }>,
): Range[] {
  const fromStart = block.ranges[0].startColumn === 1;
  return block.ranges.filter(
    (r, i) => i === 0 || !isEmptyRange(r) || (fromStart && r.startColumn === 1),
  );
}

/** A target as one range: a block's from its first line's part to its last one's. */
export function asOneRange(lines: Lines, t: TypedRange): Range {
  return range(startOf(t), endOf(lines, t));
}

/** Whether the character at `at` is in the target. */
export function targetHolds(t: TypedRange, at: Pos): boolean {
  if (t.type === "line") return spanHas(t.lines, at.lineNumber);
  return (t.type === "char" ? [t.range] : t.ranges).some(
    (r) =>
      comparePos(rangeStart(r), at) <= 0 && comparePos(at, rangeEnd(r)) < 0,
  );
}

/** Two overlapping blocks as one: every line of either, on a line of both the columns of both. */
function mergeBlocks(
  a: Extract<OperatorTarget, { type: "block" }>,
  b: Extract<OperatorTarget, { type: "block" }>,
): OperatorTarget {
  const span: LineSpan = {
    start: Math.min(a.lines.start, b.lines.start),
    end: Math.max(a.lines.end, b.lines.end),
  };
  const ranges: Range[] = [];
  for (let line = span.start; line <= span.end; line++) {
    const here = [...a.ranges, ...b.ranges].filter(
      (r) => r.startLineNumber === line,
    );
    if (here.length === 0) {
      throw new Error(`targets: merged blocks leave line ${String(line)} out`);
    }
    ranges.push(
      rangeInLine(
        line,
        Math.min(...here.map((r) => r.startColumn)),
        Math.max(...here.map((r) => r.endColumn)),
      ),
    );
  }
  return {
    ...a,
    lines: span,
    ranges,
    start: rangeStart(ranges[0]),
    toEol: a.toEol || b.toEol,
  };
}

/**
 * Targets sorted by start, overlapping ones merged into one (it keeps the
 * first one's cursor and motion). Targets only touching stay apart; blocks
 * overlap only where their columns do on a line of both (`.` of a block
 * change with the cursors a block insert left), and merge line by line. Where
 * one of two that overlap is of whole lines, both are (`d}` takes lines from
 * a line's start, characters from inside it).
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
    } else {
      const [a, b] = [linesOf(last), linesOf(t)];
      const { cursor, start, motion } = last;
      out[out.length - 1] = {
        ...(last.type === "line" ? last : { cursor, start, motion }),
        type: "line",
        lines: {
          start: Math.min(a.start, b.start),
          end: Math.max(a.end, b.end),
        },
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
  lines: Lines & Pick<TextBuffer, "getValueInRange">,
  target: TypedRange,
): string[] {
  if (target.type === "char")
    return textLines(lines.getValueInRange(target.range));
  if (target.type === "block")
    return target.ranges.map((r) => lines.getValueInRange(r));
  return linesBetween(lines, target.lines);
}

/** What a register keeps of the targets: one value each. */
export function targetsValue(
  lines: Parameters<typeof targetText>[0],
  targets: readonly TypedRange[],
): RegisterValue {
  return {
    type: targets[0].type,
    values: targets.map((target) => targetText(lines, target)),
  };
}

/** Every line from `start`'s to `end`'s. */
function wholeLinesOf(start: Pos, end: Pos): TypedRange {
  return {
    type: "line",
    lines: { start: start.lineNumber, end: end.lineNumber },
  };
}

/**
 * What a target selects on each of its lines: a range within each. An empty
 * target at a line's start is the line (`gU0` there), as Vim takes it on
 * every line but the buffer's first. There it does nothing in Vim, whose
 * reason (it looks for the line above) is none of the person's: here the
 * first line is as any other.
 */
export function targetSpans(
  ctx: Pick<ChangeContext, "buffer">,
  target: OperatorTarget,
): readonly Range[] {
  if (target.type === "block") return target.ranges;
  const { start: first, end: last } = linesOf(target);
  const out: Range[] = [];
  for (let line = first; line <= last; line++) {
    const max = ctx.buffer.getLineMaxColumn(line);
    if (target.type === "line") {
      out.push(rangeInLine(line, 1, max));
      continue;
    }
    const { range } = target;
    out.push(
      rangeInLine(
        line,
        line === range.startLineNumber ? range.startColumn : 1,
        line === range.endLineNumber && range.endColumn !== 1
          ? Math.min(range.endColumn, max)
          : max,
      ),
    );
  }
  return out;
}
