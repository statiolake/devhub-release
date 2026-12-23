/**
 * Quote objects (`:help i"`, `:help a"`): `i" a" i' a' i\` a\``. As in Vim
 * they work on the cursor's line only. A quote is escaped by a character of
 * `editor.quote_escape` before it. On a quote, the pairs are counted from the start
 * of the line to tell the opening from the closing one. Elsewhere the
 * object is the quote before the cursor and the next one (or, with no quote
 * before, the first two after). `i` leaves out the quotes, but `2i` takes
 * them (and no blanks), as `i` does once their inside is selected (`vi"i"`); `a` takes the blanks after the closing quote, or
 * before the opening one when none follow.
 */

import type { TypedRange } from "../context";
import { quoteescape } from "../options/quoteescape";
import { defineTextObject } from "../registry";
import { isBlank } from "../text";
import { order, type Cursor } from "../types";

/** The next unescaped `quote` at or after `from`, or -1. An escape character skips the next one. */
function nextQuote(
  line: string,
  from: number,
  quote: string,
  escape: string,
): number {
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (escape.includes(c)) i++;
    else if (c === quote) return i;
  }
  return -1;
}

/** The unescaped `quote` before `from` (an odd run of escapes before it escapes it), or -1. */
function prevQuote(
  line: string,
  from: number,
  quote: string,
  escape: string,
): number {
  for (let i = from - 1; i >= 0; i--) {
    let n = 0;
    while (i - n > 0 && escape.includes(line[i - n - 1])) n++;
    if (n % 2 === 1) i -= n;
    else if (line[i] === quote) return i;
  }
  return -1;
}

/** The opening and closing quote (indices) around or after the cursor at `at`, if any. */
function findPair(
  line: string,
  at: number,
  quote: string,
  escape: string,
): [number, number] | undefined {
  if (line[at] === quote) {
    // On a quote: count the pairs from the line start.
    let start = 0;
    for (;;) {
      const open = nextQuote(line, start, quote, escape);
      if (open < 0) return undefined;
      const close = nextQuote(line, open + 1, quote, escape);
      if (close < 0) return undefined;
      if (close >= at) return [open, close];
      start = close + 1;
    }
  }
  let open = prevQuote(line, at, quote, escape);
  if (open < 0) open = nextQuote(line, at, quote, escape);
  if (open < 0) return undefined;
  const close = nextQuote(line, open + 1, quote, escape);
  return close < 0 ? undefined : [open, close];
}

/** Whether the selection is exactly `from`..`to` (exclusive) of the line. */
function selected(
  { anchor, head }: Cursor,
  lineNumber: number,
  from: number,
  to: number,
): boolean {
  const [a, b] = order(anchor, head);
  return (
    a.lineNumber === lineNumber &&
    b.lineNumber === lineNumber &&
    b.column > a.column &&
    a.column === from + 1 &&
    b.column === to
  );
}

function defineQuote(id: string, quote: string) {
  return defineTextObject({
    id,
    keys: [quote],
    run(ctx, cursor, count, kind): TypedRange | undefined {
      const { lineNumber, column } = cursor.head;
      const line = ctx.buffer.getLineContent(lineNumber);
      const pair = findPair(line, column - 1, quote, ctx.option(quoteescape));
      if (!pair) return undefined;
      let [start, end] = pair; // the quotes' indices
      end += 1; // exclusive, after the closing quote
      if (kind === "inner") {
        if (count < 2 && !selected(cursor, lineNumber, start + 1, end - 1)) {
          start += 1;
          end -= 1;
        }
      } else if (isBlank(line[end])) {
        while (isBlank(line[end])) end++;
      } else {
        while (start > 0 && isBlank(line[start - 1])) start--;
      }
      return {
        type: "char",
        range: {
          startLineNumber: lineNumber,
          startColumn: start + 1,
          endLineNumber: lineNumber,
          endColumn: end + 1,
        },
      };
    },
  });
}

export const doubleQuote = defineQuote("doubleQuote", '"');
export const singleQuote = defineQuote("singleQuote", "'");
export const backtick = defineQuote("backtick", "`");
