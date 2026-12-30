import type { Lines } from "./buffer";
import type { Cursor, CursorSet, Range } from "./types";

/** From `start` to `end`, 1-based, both in it. */
export interface LineSpan {
  readonly start: number;
  readonly end: number;
}

export const allLines = (lines: Pick<Lines, "getLineCount">): LineSpan => ({
  start: 1,
  end: lines.getLineCount(),
});

/** Sorted, those that share a line made one; two that only touch stay two. */
export function mergeSharing(spans: readonly LineSpan[]): LineSpan[] {
  return merged(spans, 0);
}

/** Sorted, those that share a line or touch made one. */
export function mergeTouching(spans: readonly LineSpan[]): LineSpan[] {
  return merged(spans, 1);
}

function merged(spans: readonly LineSpan[], gap: 0 | 1): LineSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: LineSpan[] = [];
  for (const span of sorted) {
    const last = out.at(-1);
    if (last !== undefined && span.start <= last.end + gap)
      out[out.length - 1] = {
        start: last.start,
        end: Math.max(last.end, span.end),
      };
    else out.push(span);
  }
  return out;
}

/** `count` lines from each span's last, as an ex command's count takes them (`mergeSharing`); none past line `last`. */
export function fromEnds(
  spans: readonly LineSpan[],
  count: number,
  last: number,
): LineSpan[] {
  return mergeSharing(
    spans.map(({ end }) => {
      const start = Math.max(end, 1);
      return { start, end: Math.min(start + count - 1, last) };
    }),
  );
}

/** The part of a buffer of `lines` lines a range is, or `undefined` for all of it: no range, or one from its first line to its last. */
export function partOf(
  spans: readonly LineSpan[] | undefined,
  lines: number,
): readonly LineSpan[] | undefined {
  return spans?.length === 1 && spans[0].start <= 1 && spans[0].end >= lines
    ? undefined
    : spans;
}

/** The runs of consecutive lines in `lines` (sorted, distinct). */
export function spansOfLines(lines: readonly number[]): LineSpan[] {
  return mergeTouching(lines.map((line) => ({ start: line, end: line })));
}

export const spanBetween = (a: number, b: number): LineSpan => ({
  start: Math.min(a, b),
  end: Math.max(a, b),
});

export const linesSelected = ({
  anchor,
  head,
}: Pick<Cursor, "anchor" | "head">): LineSpan =>
  spanBetween(anchor.lineNumber, head.lineNumber);

export const cursorLines = ({
  cursors,
}: Pick<CursorSet, "cursors">): LineSpan[] =>
  mergeSharing(
    cursors.map(({ head }) => spanBetween(head.lineNumber, head.lineNumber)),
  );

export function linesIn(spans: readonly LineSpan[]): number[] {
  return spans.flatMap(({ start, end }) =>
    Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i),
  );
}

/** The last line a range names: the one Vim's commands of one line take. */
export const lastOf = (spans: readonly LineSpan[]): number =>
  spans[spans.length - 1].end;

/** The lines `span` whole, without the last one's line end, as a range. */
export function wholeLines(
  lines: Pick<Lines, "getLineContent">,
  { start, end }: LineSpan,
): Range {
  return {
    startLineNumber: start,
    startColumn: 1,
    endLineNumber: end,
    endColumn: lines.getLineContent(end).length + 1,
  };
}

/** The lines a range from one line's start to a later one's takes, their ends too; `undefined` for any other range. */
export const linesTaken = (range: Range): LineSpan | undefined =>
  range.startColumn === 1 &&
  range.endColumn === 1 &&
  range.endLineNumber > range.startLineNumber
    ? { start: range.startLineNumber, end: range.endLineNumber - 1 }
    : undefined;

export const spanHas = (span: LineSpan, line: number): boolean =>
  span.start <= line && line <= span.end;

export const sharesLine = (a: LineSpan, b: LineSpan): boolean =>
  a.start <= b.end && b.start <= a.end;
