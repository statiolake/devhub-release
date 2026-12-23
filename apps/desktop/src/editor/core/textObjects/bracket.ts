/**
 * Bracket objects (`:help i(`, `:help i{`, `:help i[`, `:help i<`): the
 * `count`th pair around the cursor, across lines, nesting counted.
 *
 * - On an opening bracket the pair is that bracket's; on a closing one it is
 *   the pair it closes.
 * - Brackets inside a `"` string on their line are not counted, unless the
 *   cursor is in that string itself (`f("a)", |b)`).
 * - `i` leaves out the brackets; where the open bracket ends its line, the
 *   text starts on the next line, and where the close bracket has only
 *   blanks before it, the text ends on the line before. When that leaves
 *   whole lines, the object is those lines (a `line` range, as Vim's
 *   `:help i{` gives `d` a linewise text): `di{` takes no line break with
 *   it, and `ci{` is left on a line with the first one's indent, as `cc`.
 * - With no pair around the cursor, the next one after it: the `count`th
 *   bracket opened and not closed again on the way (`di(` before the
 *   parentheses of a call). An extended selection has no such next one.
 * - In visual mode the next pair out that holds more than the selection.
 */

import type { Lines } from "../buffer";
import type { TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { afterGrapheme } from "../targets";
import type { Pos } from "../types";
import { comparePos, order } from "../types";

/** A position as a line and a 0-based UTF-16 index. */
interface At {
  readonly line: number;
  readonly index: number;
}

interface Pair {
  readonly open: string;
  readonly close: string;
}

/** The `"…"` strings of a line, as [start, end] indices of their quotes. */
function stringSpans(text: string): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && start >= 0) i++;
    else if (c === '"') {
      if (start < 0) start = i;
      else {
        out.push([start, i]);
        start = -1;
      }
    }
  }
  return out;
}

class Scanner {
  private readonly spans = new Map<number, [number, number][]>();

  constructor(
    private readonly lines: Lines,
    private readonly pair: Pair,
    /** Where the command starts: its own string is not skipped. */
    private readonly origin: At,
  ) {}

  /** The character at `p`, or `undefined` where it is skipped (in a string) or is none. */
  charAt(p: At): string | undefined {
    const text = this.lines.getLineContent(p.line);
    const c = text[p.index] as string | undefined;
    if (c === undefined) return undefined;
    let spans = this.spans.get(p.line);
    if (!spans) {
      spans = stringSpans(text);
      this.spans.set(p.line, spans);
    }
    for (const [a, b] of spans) {
      if (p.index > a && p.index < b) {
        const here = this.origin.line === p.line;
        if (!(here && this.origin.index > a && this.origin.index < b))
          return undefined;
      }
    }
    return c;
  }

  /** The unmatched open bracket before `from` (exclusive). */
  findOpen(from: At): At | undefined {
    let depth = 0;
    let line = from.line;
    let index = from.index - 1;
    for (;;) {
      for (; index >= 0; index--) {
        const c = this.charAt({ line, index });
        if (c === this.pair.close) depth++;
        else if (c === this.pair.open) {
          if (depth === 0) return { line, index };
          depth--;
        }
      }
      if (--line < 1) return undefined;
      index = this.lines.getLineContent(line).length - 1;
    }
  }

  /** The `count`th bracket opened after `from` (exclusive) and still open there. */
  findNextOpen(from: At, count: number): At | undefined {
    let depth = 0;
    let index = from.index + 1;
    for (let { line } = from; line <= this.lines.getLineCount(); line++) {
      const length = this.lines.getLineContent(line).length;
      for (; index < length; index++) {
        const c = this.charAt({ line, index });
        if (c === this.pair.close) depth = Math.max(0, depth - 1);
        else if (c === this.pair.open && ++depth === count)
          return { line, index };
      }
      index = 0;
    }
    return undefined;
  }

  /** The close bracket that matches `open`. */
  findClose(open: At): At | undefined {
    let depth = 0;
    let line = open.line;
    let index = open.index + 1;
    const count = this.lines.getLineCount();
    for (;;) {
      const length = this.lines.getLineContent(line).length;
      for (; index < length; index++) {
        const c = this.charAt({ line, index });
        if (c === this.pair.open) depth++;
        else if (c === this.pair.close) {
          if (depth === 0) return { line, index };
          depth--;
        }
      }
      if (++line > count) return undefined;
      index = 0;
    }
  }
}

const toPos = (p: At): Pos => ({ lineNumber: p.line, column: p.index + 1 });

function charRange(start: At, end: At): TypedRange {
  return {
    type: "char",
    range: {
      startLineNumber: start.line,
      startColumn: start.index + 1,
      endLineNumber: end.line,
      endColumn: end.index + 1,
    },
  };
}

/** The text of the pair `open`..`close`, with or without the brackets. */
function rangeOf(
  lines: Lines,
  open: At,
  close: At,
  inner: boolean,
): TypedRange {
  if (!inner)
    return charRange(open, { line: close.line, index: close.index + 1 });
  const openText = lines.getLineContent(open.line);
  const start: At =
    open.index + 1 >= openText.length
      ? { line: open.line + 1, index: 0 }
      : { line: open.line, index: open.index + 1 };
  const closeText = lines.getLineContent(close.line);
  if (!/^[ \t]*$/.test(closeText.slice(0, close.index)))
    return charRange(start, close);
  // The close bracket starts its line (after blanks): the text ends on the
  // line before, past the lines of blanks only.
  let endLine = close.line - 1;
  while (endLine >= start.line) {
    const text = lines.getLineContent(endLine);
    if (text.length > 0 && /^[ \t]*$/.test(text)) endLine--;
    else break;
  }
  if (endLine < start.line) return charRange(start, start);
  if (start.index === 0 && start.line > open.line)
    return { type: "line", startLine: start.line, endLine };
  return charRange(start, {
    line: endLine,
    index: lines.getLineContent(endLine).length,
  });
}

function pairObject(
  pair: Pair,
  ctx: Parameters<Parameters<typeof defineTextObject>[0]["run"]>[0],
  cursor: Parameters<Parameters<typeof defineTextObject>[0]["run"]>[1],
  count: number,
): TypedRange | undefined {
  const lines = ctx.buffer;
  const inner = ctx.objectKind === "inner";
  const visual = comparePos(cursor.anchor, cursor.head) !== 0;
  const [first, last] = order(cursor.anchor, cursor.head);
  const from: At = { line: first.lineNumber, index: first.column - 1 };
  const scan = new Scanner(lines, pair, {
    line: cursor.head.lineNumber,
    index: cursor.head.column - 1,
  });
  const selectionEnd = afterGrapheme(lines, last);

  let open: At | undefined =
    scan.charAt(from) === pair.open ? from : scan.findOpen(from);
  let remaining = count;
  for (; open; open = scan.findOpen(open)) {
    const close = scan.findClose(open);
    if (!close) continue;
    const found = rangeOf(lines, open, close, inner);
    if (visual) {
      // Only a pair that holds more than the selection.
      const [a, b] = bounds(lines, found);
      const holds =
        comparePos(a, toPos(from)) <= 0 &&
        comparePos(b, selectionEnd) >= 0 &&
        !(
          comparePos(a, toPos(from)) === 0 && comparePos(b, selectionEnd) === 0
        );
      if (!holds) continue;
    }
    if (--remaining === 0) return found;
  }
  if (visual || remaining < count) return undefined;
  open = scan.findNextOpen(from, count);
  const close = open && scan.findClose(open);
  return open && close && rangeOf(lines, open, close, inner);
}

/** The start and the exclusive end of a range. */
function bounds(lines: Lines, r: TypedRange): [Pos, Pos] {
  if (r.type === "char")
    return [
      { lineNumber: r.range.startLineNumber, column: r.range.startColumn },
      { lineNumber: r.range.endLineNumber, column: r.range.endColumn },
    ];
  if (r.type === "line")
    return [
      { lineNumber: r.startLine, column: 1 },
      {
        lineNumber: r.endLine,
        column: lines.getLineContent(r.endLine).length + 1,
      },
    ];
  throw new Error("a bracket object is never a block");
}

export const paren = defineTextObject({
  id: "paren",
  keys: ["(", ")", "b"],
  run: (ctx, cursor, count) =>
    pairObject({ open: "(", close: ")" }, ctx, cursor, count),
});

export const brace = defineTextObject({
  id: "brace",
  keys: ["{", "}", "B"],
  run: (ctx, cursor, count) =>
    pairObject({ open: "{", close: "}" }, ctx, cursor, count),
});

export const bracket = defineTextObject({
  id: "bracket",
  keys: ["[", "]"],
  run: (ctx, cursor, count) =>
    pairObject({ open: "[", close: "]" }, ctx, cursor, count),
});

export const angle = defineTextObject({
  id: "angle",
  keys: ["<lt>", ">"],
  run: (ctx, cursor, count) =>
    pairObject({ open: "<", close: ">" }, ctx, cursor, count),
});
