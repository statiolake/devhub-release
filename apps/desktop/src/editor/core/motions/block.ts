/**
 * Sentences, paragraphs and sections (`:help (`, `{`, `[[`): `( )` move by
 * sentence, `{ }` by paragraph (a line with no characters), `[[ ]] [] ][`
 * by section (a line starting with `{` or `}`). These follow Vim's
 * `findsent` (`textWalk.ts`) and `findpar` step by step. Every cursor moves
 * by itself.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import { findSentence, TextWalk } from "../textWalk";
import { firstNonBlankIndex, lastGraphemeStart } from "../text";
import type { Cursor, Pos } from "../types";
import { charwise } from "../types";

interface Paragraph {
  readonly line: number;
  /** Ended on the last character of the last line: the motion includes it. */
  readonly inclusive: boolean;
  readonly col: number;
}

/**
 * Vim's `findpar`: the line `count` paragraphs (or sections, by `what`:
 * "" for paragraphs, `{` or `}`) on; `both` also stops at a `}` line.
 */
function findParagraph(
  ctx: MotionContext,
  fromLine: number,
  forward: boolean,
  count: number,
  what: string,
  both: boolean,
): Paragraph | undefined {
  const w = new TextWalk(ctx.buffer);
  const dir = forward ? 1 : -1;
  let curr = fromLine;
  while (count--) {
    let didSkip = false;
    for (let first = true; ; first = false) {
      if (w.line(curr) !== "") didSkip = true;
      if (!first && didSkip && w.startsParagraph(curr, what, both)) break;
      curr += dir;
      if (curr < 1 || curr > w.last) {
        if (count) return undefined;
        curr -= dir;
        break;
      }
    }
    if (both && w.line(curr)[0] === "}") curr = Math.min(curr + 1, w.last);
  }
  if (curr === w.last && what !== "}" && forward) {
    const text = w.line(curr);
    if (text.length > 0)
      return { line: curr, col: lastGraphemeStart(text), inclusive: true };
  }
  return { line: curr, col: 0, inclusive: false };
}

function sentence(forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): Pos | undefined => {
    const at = findSentence(new TextWalk(ctx.buffer), forward ? 1 : -1, count, {
      line: cursor.head.lineNumber,
      col: cursor.head.column - 1,
    });
    if (!at) return undefined;
    const len = ctx.buffer.getLineContent(at.line).length;
    // only an operator may reach the end of a line (`d)` at the last sentence)
    const c =
      ctx.operator === undefined && at.col >= len && len > 0
        ? lastGraphemeStart(ctx.buffer.getLineContent(at.line))
        : at.col;
    return { lineNumber: at.line, column: c + 1 };
  };
}

export const sentenceBackward = defineMotion({
  id: "sentenceBackward",
  numbered: true,
  keys: ["("],
  type: "exclusive",
  jump: true,
  run: sentence(false),
});

export const sentenceForward = defineMotion({
  id: "sentenceForward",
  numbered: true,
  keys: [")"],
  type: "exclusive",
  jump: true,
  run: sentence(true),
});

function paragraph(forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): MotionResult | undefined => {
    const r = findParagraph(
      ctx,
      cursor.head.lineNumber,
      forward,
      count,
      "",
      false,
    );
    if (!r) return undefined;
    return {
      pos: { lineNumber: r.line, column: r.col + 1 },
      type: charwise(r.inclusive),
    };
  };
}

export const paragraphBackward = defineMotion({
  id: "paragraphBackward",
  numbered: true,
  keys: ["{"],
  type: "exclusive",
  jump: true,
  run: paragraph(false),
});

export const paragraphForward = defineMotion({
  id: "paragraphForward",
  numbered: true,
  keys: ["}"],
  type: "exclusive",
  jump: true,
  run: paragraph(true),
});

function section(forward: boolean, what: "{" | "}") {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): MotionResult | undefined => {
    // as in Vim, `]]` after an operator also stops at a `}` line
    const both = ctx.operator !== undefined && forward && what === "{";
    const r = findParagraph(
      ctx,
      cursor.head.lineNumber,
      forward,
      count,
      what,
      both,
    );
    if (!r) return undefined;
    const col =
      ctx.operator === undefined
        ? firstNonBlankIndex(ctx.buffer.getLineContent(r.line))
        : r.col;
    return {
      pos: { lineNumber: r.line, column: col + 1 },
      type: charwise(r.inclusive),
    };
  };
}

export const sectionForward = defineMotion({
  id: "sectionForward",
  keys: ["]]"],
  type: "exclusive",
  jump: true,
  run: section(true, "{"),
});

export const sectionBackward = defineMotion({
  id: "sectionBackward",
  keys: ["[["],
  type: "exclusive",
  jump: true,
  run: section(false, "{"),
});

export const sectionEndForward = defineMotion({
  id: "sectionEndForward",
  keys: ["]["],
  type: "exclusive",
  jump: true,
  run: section(true, "}"),
});

export const sectionEndBackward = defineMotion({
  id: "sectionEndBackward",
  keys: ["[]"],
  type: "exclusive",
  jump: true,
  run: section(false, "}"),
});
