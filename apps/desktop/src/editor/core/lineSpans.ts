/** Runs of a buffer's lines. */

import type { Lines } from "./buffer";
import type { Range } from "./types";

/** From `start` to `end`, 1-based, both in it. */
export interface LineSpan {
  readonly start: number;
  readonly end: number;
}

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

/** `count` lines from each span's last, as an ex command's count takes them; none past line `last`. */
export function fromEnds(
  spans: readonly LineSpan[],
  count: number,
  last: number,
): LineSpan[] {
  return spans.map(({ end }) => {
    const start = Math.max(end, 1);
    return { start, end: Math.min(start + count - 1, last) };
  });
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

/** Every line of `spans`, each in its order. */
export function linesIn(spans: readonly LineSpan[]): number[] {
  return spans.flatMap(({ start, end }) =>
    Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i),
  );
}

/** The last line a range names: the one Vim's commands of one line take. */
export const lastOf = (spans: readonly LineSpan[]): number =>
  spans[spans.length - 1].end;

/** Lines `first`..`last` whole, without the last one's line end, as a range. */
export function wholeLines(
  lines: Pick<Lines, "getLineContent">,
  first: number,
  last: number,
): Range {
  return {
    startLineNumber: first,
    startColumn: 1,
    endLineNumber: last,
    endColumn: lines.getLineContent(last).length + 1,
  };
}

/** Whether `line` is one of `span`'s. */
export const spanHas = (span: LineSpan, line: number): boolean =>
  span.start <= line && line <= span.end;
