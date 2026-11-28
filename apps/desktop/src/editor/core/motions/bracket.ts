/**
 * Bracket motions (`:help %`, `:help [(`). `%` jumps to the match of the
 * bracket at or after the cursor; with a count it is `{N}%`, a line of the
 * file (the one entry, `absolute` only then, as Vim's `nv_percent`).
 * `[( [{ ]) ]}` go to the count'th unmatched bracket around the cursor.
 *
 * Brackets in a double-quoted string, in a `'x'` character literal, or
 * escaped by a backslash are skipped, unless the search starts there
 * (then only brackets in the same state, on the same line, count), as in
 * Vim's `findmatchlimit`.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import type { Pos } from "../types";

const OPEN = "([{";
const CLOSE = ")]}";

/** Per column (0-based) of `text`: is it inside double quotes or a char literal. */
function quotedColumns(text: string): boolean[] {
  const quoted: boolean[] = new Array<boolean>(text.length).fill(false);
  // An odd number of unescaped `"` makes the line's quotes unreliable: ignore them.
  let quotes = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') quotes++;
  }
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      quoted[i] = inString;
      if (i + 1 < text.length) quoted[i + 1] = inString;
      i++;
    } else if (c === '"' && quotes % 2 === 0) {
      inString = !inString;
      quoted[i] = true;
    } else if (inString) {
      quoted[i] = true;
    } else if (c === "'") {
      // `'('` or `'\('`: the bracket between is a character, not a bracket.
      const len = text[i + 1] === "\\" ? 4 : 3;
      if (i + len <= text.length && text[i + len - 1] === "'") {
        for (let k = i + 1; k < i + len - 1; k++) quoted[k] = true;
        i += len - 1;
      }
    }
  }
  return quoted;
}

/** Is the character at 0-based `at` preceded by an odd number of backslashes. */
function isEscaped(text: string, at: number): boolean {
  let n = 0;
  while (at - n - 1 >= 0 && text[at - n - 1] === "\\") n++;
  return n % 2 === 1;
}

interface Scan {
  readonly open: string;
  readonly close: string;
  readonly forward: boolean;
  /** The brackets that count are in quotes (the search started in some). */
  readonly inQuote: boolean;
  /** The brackets that count are backslash-escaped. */
  readonly escaped: boolean;
}

/**
 * The match of the bracket at `from` going `scan.forward` (depth 0 at the
 * start: the first closing bracket that is not matched by one opened since),
 * or `undefined`. `from` itself is not looked at.
 */
function findUnmatched(
  ctx: MotionContext,
  from: Pos,
  scan: Scan,
): Pos | undefined {
  const last = ctx.buffer.getLineCount();
  const step = scan.forward ? 1 : -1;
  const same = scan.forward ? scan.close : scan.open;
  const other = scan.forward ? scan.open : scan.close;
  let depth = 0;
  for (let line = from.lineNumber; line >= 1 && line <= last; line += step) {
    if (scan.inQuote && line !== from.lineNumber) return undefined;
    const text = ctx.buffer.getLineContent(line);
    const quoted = quotedColumns(text);
    let i =
      line === from.lineNumber
        ? from.column - 1 + step
        : scan.forward
          ? 0
          : text.length - 1;
    for (; i >= 0 && i < text.length; i += step) {
      const c = text[i];
      if (c !== same && c !== other) continue;
      if (quoted[i] !== scan.inQuote) continue;
      if (isEscaped(text, i) !== scan.escaped) continue;
      if (c === other) depth++;
      else if (depth === 0) return { lineNumber: line, column: i + 1 };
      else depth--;
    }
  }
  return undefined;
}

/** The scan for the bracket at 0-based `at` of `text`, going to its match. */
function scanFor(text: string, at: number): Scan {
  const c = text[at];
  const o = OPEN.indexOf(c);
  const forward = o >= 0;
  const k = forward ? o : CLOSE.indexOf(c);
  return {
    open: OPEN[k],
    close: CLOSE[k],
    forward,
    inQuote: quotedColumns(text)[at],
    escaped: isEscaped(text, at),
  };
}

/** The scan for the unmatched `open` (or `close`) around a cursor at 0-based `at`. */
function scanAround(
  text: string,
  at: number,
  k: number,
  forward: boolean,
): Scan {
  return {
    open: OPEN[k],
    close: CLOSE[k],
    forward,
    inQuote: quotedColumns(text)[at] ?? false,
    escaped: false,
  };
}

function firstNonBlank(text: string): number {
  const m = /\S/u.exec(text);
  return m ? m.index + 1 : Math.max(1, text.length);
}

export const matchPair = defineMotion({
  id: "matchPair",
  numbered: true,
  keys: ["%"],
  type: "inclusive",
  jump: true,
  // `{N}%` is a line of the file; `%` alone is relative to each cursor.
  absolute: (count) => count !== undefined,
  run(ctx, cursor, count): Pos | MotionResult | undefined {
    if (ctx.count !== undefined) {
      if (count > 100) return undefined;
      const lines = ctx.buffer.getLineCount();
      const lineNumber = Math.min(
        lines,
        Math.max(1, Math.floor((count * lines + 99) / 100)),
      );
      return {
        pos: {
          lineNumber,
          column: firstNonBlank(ctx.buffer.getLineContent(lineNumber)),
        },
        type: "linewise",
      };
    }
    const { lineNumber, column } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    // The first bracket at or after the cursor on the line.
    let at = column - 1;
    while (
      at < text.length &&
      !OPEN.includes(text[at]) &&
      !CLOSE.includes(text[at])
    )
      at++;
    if (at >= text.length) return undefined;
    return findUnmatched(
      ctx,
      { lineNumber, column: at + 1 },
      scanFor(text, at),
    );
  },
});

function unmatched(k: number, forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: { readonly head: Pos },
    count: number,
  ): Pos | undefined => {
    let pos = cursor.head;
    let found: Pos | undefined;
    for (let n = 0; n < count; n++) {
      const text = ctx.buffer.getLineContent(pos.lineNumber);
      const next = findUnmatched(
        ctx,
        pos,
        scanAround(text, pos.column - 1, k, forward),
      );
      // A count past the outermost bracket goes to the outermost one.
      if (next === undefined) break;
      found = pos = next;
    }
    return found;
  };
}

export const unmatchedParenBackward = defineMotion({
  id: "unmatchedParenBackward",
  keys: ["[("],
  type: "exclusive",
  jump: true,
  run: unmatched(0, false),
});
export const unmatchedBraceBackward = defineMotion({
  id: "unmatchedBraceBackward",
  keys: ["[{"],
  type: "exclusive",
  jump: true,
  run: unmatched(2, false),
});
export const unmatchedParenForward = defineMotion({
  id: "unmatchedParenForward",
  keys: ["])"],
  type: "exclusive",
  jump: true,
  run: unmatched(0, true),
});
export const unmatchedBraceForward = defineMotion({
  id: "unmatchedBraceForward",
  keys: ["]}"],
  type: "exclusive",
  jump: true,
  run: unmatched(2, true),
});
