/**
 * Sentence objects (`:help is`, `as`), a port of Vim's `current_sent` over
 * its `findsent` (`textWalk.ts`, as the `(` `)` motions). `is` counts the blanks between sentences as one, `as`
 * takes a sentence with the blanks after it (or before it, with none after).
 * In visual mode a selection longer than one character is extended:
 * forward, or backward when the head is before the anchor.
 */

import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { motionTarget, charRange, afterGrapheme } from "../targets";
import { findSentence, TextWalk, type At, posOf, atOf } from "../textWalk";
import { isBlank } from "../text";
import { isVisual, type Cursor } from "../types";

function findFirstBlank(t: TextWalk, p: At): void {
  while (t.decl(p) !== -1) {
    if (!isBlank(t.at(p))) {
      t.incl(p);
      break;
    }
  }
}

/** `at` where there is no next sentence that way. */
const sentenceFrom = (t: TextWalk, way: 1 | -1, at: At): At =>
  findSentence(t, way, 1, at) ?? at;

/** `findsent_forward`: `cur` is at the start of a sentence (`atStart`) or in the blanks after one. */
function findSentenceForward(
  t: TextWalk,
  count: number,
  atStart: boolean,
  cur: At,
): At {
  let pos = cur;
  while (count-- > 0) {
    pos = sentenceFrom(t, 1, pos);
    if (atStart) findFirstBlank(t, pos);
    if (count === 0 || atStart) t.decl(pos);
    atStart = !atStart;
  }
  return pos;
}

const same = (a: At, b: At): boolean => a.line === b.line && a.col === b.col;
const before = (a: At, b: At): boolean =>
  a.line < b.line || (a.line === b.line && a.col < b.col);

function sentence(
  ctx: TextObjectContext,
  cursor: Cursor,
  count: number,
  include: boolean,
): TypedRange | undefined {
  const t = new TextWalk(ctx.buffer);
  /** Both ends in it, as a visual selection's. */
  const inclusive = (start: At, end: At): TypedRange =>
    charRange(posOf(start), afterGrapheme(ctx.buffer, posOf(end)));
  const visual = isVisual(ctx.mode);
  const startPos: At = atOf(cursor.head);
  const anchor: At = atOf(cursor.anchor);
  /** `as` counts a sentence and the blanks after it as two. */
  const steps = include ? count * 2 : count;
  let cur = findSentence(t, 1, 1, startPos) ?? { ...startPos };
  const pos: At = { ...startPos };
  let extend = visual && !same(startPos, anchor);

  for (;;) {
    if (extend && before(startPos, anchor)) {
      // The cursor is at the start of the selection: where is it? In the
      // blanks before a sentence, in a sentence (or just after it), or at
      // the start of one.
      let atStart = true;
      t.decl(pos);
      while (before(pos, cur)) {
        if (!isBlank(t.at(pos))) {
          atStart = false;
          break;
        }
        t.incl(pos);
      }
      if (!atStart) {
        cur = sentenceFrom(t, -1, cur);
        if (same(cur, startPos)) atStart = true;
        else cur = sentenceFrom(t, 1, cur); // inside one: its end
      }
      for (let n = steps; n > 0; n--) {
        if (atStart) findFirstBlank(t, cur);
        if (!atStart || (!include && !isBlank(t.at(cur))))
          cur = sentenceFrom(t, -1, cur);
        atStart = !atStart;
      }
      return inclusive(cur, anchor);
    }
    if (extend) {
      // The cursor is at the end of the selection.
      t.incl(pos);
      let atStart = true;
      if (!same(pos, cur)) {
        atStart = false;
        while (before(pos, cur)) {
          if (!isBlank(t.at(pos))) {
            atStart = true;
            break;
          }
          t.incl(pos);
        }
        if (atStart)
          cur = sentenceFrom(t, -1, cur); // in the sentence
        else cur = { ...startPos }; // in or before the blanks before a sentence
      }
      cur = findSentenceForward(t, steps, atStart, cur);
      return inclusive(anchor, cur);
    }

    // If the cursor started on a blank, is it just before the start of the next sentence?
    while (isBlank(t.at(pos))) t.incl(pos);
    let startBlank: boolean;
    if (same(pos, cur)) {
      startBlank = true;
      findFirstBlank(t, startPos);
    } else {
      startBlank = false;
      cur = sentenceFrom(t, -1, cur);
      startPos.line = cur.line;
      startPos.col = cur.col;
    }
    let ncount: number;
    if (include) ncount = count * 2;
    else {
      ncount = count;
      if (startBlank) ncount--;
    }
    if (ncount > 0) cur = findSentenceForward(t, ncount, true, cur);
    else t.decl(cur);

    if (include) {
      if (startBlank) {
        findFirstBlank(t, cur);
        if (isBlank(t.at(cur))) t.decl(cur);
      } else if (!isBlank(t.at(cur))) findFirstBlank(t, startPos);
    }

    if (visual) {
      // Avoid getting stuck with "is" on a single space before a sentence.
      if (same(startPos, cur)) {
        extend = true;
        continue;
      }
      return inclusive(startPos, cur);
    }

    // Include a newline after the sentence, if there is one.
    const end: At = { ...cur };
    const r = t.incl(end);
    const from = posOf(startPos);
    if (r === -1) return inclusive(startPos, cur);
    return motionTarget(
      ctx.buffer,
      from,
      posOf(end),
      "exclusive",
      undefined,
      1,
    );
  }
}

export const sentenceObject = defineTextObject({
  id: "sentence",
  keepsDirection: true,
  keys: ["s"],
  run: (ctx, cursor, count, kind) =>
    sentence(ctx, cursor, count, kind === "around"),
});
