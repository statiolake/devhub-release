/**
 * Bracket objects (`:help i(`, `:help i{`, `:help i[`, `:help i<`): the
 * `count`th pair around the cursor, across lines, nesting counted.
 *
 * - On an opening bracket the pair is that bracket's; on a closing one it is
 *   the pair it closes.
 * - A bracket after a backslash is not counted. The open bracket is looked
 *   for whatever the quotes, its close as `%` finds it from there
 *   (`motions/bracket.ts` `closeOf`), past those in quotes: Vim's
 *   `current_block` does the same.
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

import type { At } from "../textWalk";
import type { Lines } from "../buffer";
import type { TypedRange } from "../context";
import { BRACKETS, type BracketPair } from "../brackets";
import { closeOf } from "../motions/bracket";
import { defineTextObject } from "../registry";
import { afterGrapheme, endOf, startOf } from "../targets";
import { isBlankLine, isEscaped } from "../text";
import { type Pos, comparePos, order } from "../types";

class Scanner {
  constructor(
    private readonly lines: Lines,
    private readonly pair: BracketPair,
  ) {}

  /** The bracket at `p` when it is one that counts. */
  bracketAt({ line, col }: At): string | undefined {
    const text = this.lines.getLineContent(line);
    const c = text[col] as string | undefined;
    if (c !== this.pair.open && c !== this.pair.close) return undefined;
    return isEscaped(text, col) ? undefined : c;
  }

  /** The unmatched open bracket before `from` (exclusive). */
  findOpen(from: At): At | undefined {
    let depth = 0;
    let line = from.line;
    let col = from.col - 1;
    for (;;) {
      for (; col >= 0; col--) {
        const c = this.bracketAt({ line, col });
        if (c === this.pair.close) depth++;
        else if (c === this.pair.open) {
          if (depth === 0) return { line, col };
          depth--;
        }
      }
      if (--line < 1) return undefined;
      col = this.lines.getLineContent(line).length - 1;
    }
  }

  /** The `count`th bracket opened after `from` (exclusive) and still open there. */
  findNextOpen(from: At, count: number): At | undefined {
    let depth = 0;
    let col = from.col + 1;
    for (let { line } = from; line <= this.lines.getLineCount(); line++) {
      const length = this.lines.getLineContent(line).length;
      for (; col < length; col++) {
        const c = this.bracketAt({ line, col });
        if (c === this.pair.close) depth = Math.max(0, depth - 1);
        else if (c === this.pair.open && ++depth === count)
          return { line, col };
      }
      col = 0;
    }
    return undefined;
  }
}

const toPos = (p: At): Pos => ({ lineNumber: p.line, column: p.col + 1 });

/** Where the pair opened at `open` closes. */
function findClose(lines: Lines, open: At, pair: BracketPair): At | undefined {
  const close = closeOf(lines, toPos(open), pair);
  return close && { line: close.lineNumber, col: close.column - 1 };
}

function charRange(start: At, end: At): TypedRange {
  return {
    type: "char",
    range: {
      startLineNumber: start.line,
      startColumn: start.col + 1,
      endLineNumber: end.line,
      endColumn: end.col + 1,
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
  if (!inner) return charRange(open, { line: close.line, col: close.col + 1 });
  const openText = lines.getLineContent(open.line);
  const start: At =
    open.col + 1 >= openText.length
      ? { line: open.line + 1, col: 0 }
      : { line: open.line, col: open.col + 1 };
  const closeText = lines.getLineContent(close.line);
  if (!isBlankLine(closeText.slice(0, close.col)))
    return charRange(start, close);
  // The close bracket starts its line (after blanks): the text ends on the
  // line before, past the lines of blanks only.
  let endLine = close.line - 1;
  while (endLine >= start.line) {
    const text = lines.getLineContent(endLine);
    if (text.length > 0 && isBlankLine(text)) endLine--;
    else break;
  }
  if (endLine < start.line) return charRange(start, start);
  if (start.col === 0 && start.line > open.line)
    return { type: "line", lines: { start: start.line, end: endLine } };
  return charRange(start, {
    line: endLine,
    col: lines.getLineContent(endLine).length,
  });
}

function pairObject(
  pair: BracketPair,
  ctx: Parameters<Parameters<typeof defineTextObject>[0]["run"]>[0],
  cursor: Parameters<Parameters<typeof defineTextObject>[0]["run"]>[1],
  count: number,
): TypedRange | undefined {
  const lines = ctx.buffer;
  const inner = ctx.objectKind === "inner";
  const visual = comparePos(cursor.anchor, cursor.head) !== 0;
  const [first, last] = order(cursor.anchor, cursor.head);
  const from: At = { line: first.lineNumber, col: first.column - 1 };
  const scan = new Scanner(lines, pair);
  const selectionEnd = afterGrapheme(lines, last);

  let open: At | undefined =
    scan.bracketAt(from) === pair.open ? from : scan.findOpen(from);
  let remaining = count;
  for (; open; open = scan.findOpen(open)) {
    const close = findClose(lines, open, pair);
    if (!close) continue;
    const found = rangeOf(lines, open, close, inner);
    if (visual) {
      // Only a pair that holds more than the selection.
      const a = startOf(found);
      const b = endOf(lines, found);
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
  const close = open && findClose(lines, open, pair);
  return open && close && rangeOf(lines, open, close, inner);
}

export const paren = defineTextObject({
  id: "paren",
  keys: ["(", ")", "b"],
  run: (ctx, cursor, count) => pairObject(BRACKETS.paren, ctx, cursor, count),
});

export const brace = defineTextObject({
  id: "brace",
  keys: ["{", "}", "B"],
  run: (ctx, cursor, count) => pairObject(BRACKETS.brace, ctx, cursor, count),
});

export const bracket = defineTextObject({
  id: "bracket",
  keys: ["[", "]"],
  run: (ctx, cursor, count) => pairObject(BRACKETS.bracket, ctx, cursor, count),
});

export const angle = defineTextObject({
  id: "angle",
  keys: ["<lt>", ">"],
  run: (ctx, cursor, count) => pairObject(BRACKETS.angle, ctx, cursor, count),
});
