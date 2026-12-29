/**
 * Bracket motions (`:help %`, `:help [(`). `%` jumps to the match of the
 * bracket at or after the cursor; with a count it is `{N}%`, a line of the
 * file (the one entry, `absolute` only then, as Vim's `nv_percent`).
 * `[( [{ ]) ]}` go to the count'th unmatched bracket around the cursor.
 *
 * Brackets in a double-quoted string, in a `'x'` character literal, or
 * escaped by a backslash are skipped, but for those in quotes on the line of
 * a search that starts in quotes. The search goes on past the quotes: `[{`
 * in a string goes to the block it is in. `%` on an escaped bracket goes to
 * an escaped one.
 */

import { BRACKETS, type BracketPair } from "../brackets";
import { type Lines, lineWithin } from "../buffer";
import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import type { Cursor, Pos } from "../types";
import { toLine } from "../options/startofline";
import { isEscaped } from "../text";

/** Those `%` matches. */
const PAIRS: readonly BracketPair[] = [
  BRACKETS.paren,
  BRACKETS.bracket,
  BRACKETS.brace,
];

/** The pair `%` matches that `char` is one of. */
const pairAt = (char: string): BracketPair | undefined =>
  PAIRS.find(({ open, close }) => char === open || char === close);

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

interface Scan extends BracketPair {
  readonly forward: boolean;
  /** The search started in quotes: brackets in quotes on its line count too. */
  readonly inQuote: boolean;
  /** The brackets that count are backslash-escaped. */
  readonly escaped: boolean;
}

/**
 * The match of the bracket at `from` going `scan.forward` (depth 0 at the
 * start: the first closing bracket that is not matched by one opened since),
 * or `undefined`. `from` itself is not looked at.
 */
function findUnmatched(lines: Lines, from: Pos, scan: Scan): Pos | undefined {
  const last = lines.getLineCount();
  const step = scan.forward ? 1 : -1;
  const same = scan.forward ? scan.close : scan.open;
  const other = scan.forward ? scan.open : scan.close;
  let depth = 0;
  for (let line = from.lineNumber; line >= 1 && line <= last; line += step) {
    const text = lines.getLineContent(line);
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
      if (quoted[i] && !(scan.inQuote && line === from.lineNumber)) continue;
      if (isEscaped(text, i) !== scan.escaped) continue;
      if (c === other) depth++;
      else if (depth === 0) return { lineNumber: line, column: i + 1 };
      else depth--;
    }
  }
  return undefined;
}

/** The scan for the bracket at 0-based `at` of `text`, going to its match. */
function scanFor(text: string, at: number, pair: BracketPair): Scan {
  return {
    ...scanAround(text, at, pair, text[at] === pair.open),
    escaped: isEscaped(text, at),
  };
}

/** The scan for the unmatched `open` (or `close`) around a cursor at 0-based `at`. */
function scanAround(
  text: string,
  at: number,
  pair: BracketPair,
  forward: boolean,
): Scan {
  return {
    ...pair,
    forward,
    inQuote: quotedColumns(text)[at] ?? false,
    escaped: false,
  };
}

/** The bracket that closes the one at `open`, as `%` finds it (a text object's end too). */
export function closeOf(
  lines: Lines,
  open: Pos,
  pair: BracketPair,
): Pos | undefined {
  const text = lines.getLineContent(open.lineNumber);
  return findUnmatched(
    lines,
    open,
    scanAround(text, open.column - 1, pair, true),
  );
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
      const lineNumber = lineWithin(
        ctx.buffer,
        Math.ceil((count * ctx.buffer.getLineCount()) / 100),
      );
      return {
        ...toLine(ctx, cursor, lineNumber),
        type: "linewise",
      };
    }
    const { lineNumber, column } = cursor.head;
    const text = ctx.buffer.getLineContent(lineNumber);
    // The first bracket at or after the cursor on the line.
    for (let at = column - 1; at < text.length; at++) {
      const pair = pairAt(text[at]);
      if (pair === undefined) continue;
      return findUnmatched(
        ctx.buffer,
        { lineNumber, column: at + 1 },
        scanFor(text, at, pair),
      );
    }
    return undefined;
  },
});

function unmatched(pair: BracketPair, forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: Pick<Cursor, "head">,
    count: number,
  ): Pos | undefined => {
    let pos = cursor.head;
    let found: Pos | undefined;
    for (let n = 0; n < count; n++) {
      const text = ctx.buffer.getLineContent(pos.lineNumber);
      const next = findUnmatched(
        ctx.buffer,
        pos,
        scanAround(text, pos.column - 1, pair, forward),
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
  run: unmatched(BRACKETS.paren, false),
});
export const unmatchedBraceBackward = defineMotion({
  id: "unmatchedBraceBackward",
  keys: ["[{"],
  type: "exclusive",
  jump: true,
  run: unmatched(BRACKETS.brace, false),
});
export const unmatchedParenForward = defineMotion({
  id: "unmatchedParenForward",
  keys: ["])"],
  type: "exclusive",
  jump: true,
  run: unmatched(BRACKETS.paren, true),
});
export const unmatchedBraceForward = defineMotion({
  id: "unmatchedBraceForward",
  keys: ["]}"],
  type: "exclusive",
  jump: true,
  run: unmatched(BRACKETS.brace, true),
});
