/**
 * Sentence objects (`:help is`, `as`), a port of Vim's `current_sent` over
 * its `findsent` (the `(` `)` motions' rule): a sentence ends at `.` `!` or
 * `?`, any closing `)]"'`, and then a blank or the end of a line; an empty
 * line is a boundary. `is` counts the blanks between sentences as one, `as`
 * takes a sentence with the blanks after it (or before it, with none after).
 * In visual mode a selection longer than one character is extended:
 * forward, or backward when the head is before the anchor.
 */

import type { Lines } from "../buffer";
import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { motionTarget } from "../targets";
import { nextGrapheme, previousGrapheme } from "../text";
import type { Cursor } from "../types";
import { isVisualMode } from "./word";

/** A position as Vim's `pos_T`: a 1-based line and a 0-based offset, which may be the line's end (its NUL). */
interface P {
  line: number;
  col: number;
}

const END_PUNCT = ".!?";
const CLOSERS = ")]\"'";

class Text {
  constructor(private readonly lines: Lines) {}

  get last(): number {
    return this.lines.getLineCount();
  }

  line(n: number): string {
    return this.lines.getLineContent(n);
  }

  /** The character at `p`, or "" at a line's end (Vim's NUL). */
  at(p: P): string {
    const t = this.line(p.line);
    return p.col < t.length ? t.slice(p.col, nextGrapheme(t, p.col)) : "";
  }

  /** `inc()`: -1 at the end of the buffer, 1 onto the next line, 2 onto a line's end, else 0. */
  inc(p: P): number {
    const t = this.line(p.line);
    if (p.col < t.length) {
      p.col = nextGrapheme(t, p.col);
      return p.col < t.length ? 0 : 2;
    }
    if (p.line < this.last) {
      p.line++;
      p.col = 0;
      return 1;
    }
    return -1;
  }

  /** `dec()`. */
  dec(p: P): number {
    if (p.col > 0) {
      p.col = previousGrapheme(this.line(p.line), p.col);
      return 0;
    }
    if (p.line > 1) {
      p.line--;
      p.col = this.line(p.line).length;
      return 1;
    }
    return -1;
  }

  /** `incl()`: as `inc`, skipping a line's end. */
  incl(p: P): number {
    let r = this.inc(p);
    if (r >= 1 && p.col > 0) r = this.inc(p);
    return r;
  }

  /** `decl()`. */
  decl(p: P): number {
    let r = this.dec(p);
    if (r === 1 && p.col > 0) r = this.dec(p);
    return r;
  }

  /** `startPS(lnum, NUL, FALSE)`: an empty line or a form feed starts a paragraph. */
  startsParagraph(line: number): boolean {
    const t = this.line(line);
    return t.length === 0 || t[0] === "\f";
  }
}

function isWhite(c: string): boolean {
  return c === " " || c === "\t";
}

function inSet(set: string, c: string): boolean {
  return c.length > 0 && set.includes(c);
}

/** Vim's `findsent`: where `count` sentences forward or backward from `from` lead, or `undefined` where it fails. */
function findSentence(
  t: Text,
  dir: 1 | -1,
  count: number,
  from: P,
): P | undefined {
  const pos = { ...from };
  const step = (p: P) => (dir === 1 ? t.incl(p) : t.decl(p));
  let noskip = false;
  while (count-- > 0) {
    let found = false;
    if (t.at(pos) === "") {
      // On an empty line: skip up to a non-empty one.
      do {
        if (step(pos) === -1) break;
      } while (t.at(pos) === "");
      if (dir === 1) found = true;
    } else if (dir === 1 && pos.col === 0 && t.startsParagraph(pos.line)) {
      if (pos.line === t.last) return undefined;
      pos.line++;
      found = true;
    } else if (dir === -1) {
      t.decl(pos);
    }

    if (!found) {
      // Go back to the previous non-white non-punctuation character.
      let foundDot = false;
      for (;;) {
        const c = t.at(pos);
        if (!isWhite(c) && !inSet(`${END_PUNCT}${CLOSERS}`, c)) break;
        const tpos = { ...pos };
        if (
          t.decl(tpos) === -1 ||
          (t.line(tpos.line).length === 0 && dir === 1)
        )
          break;
        if (foundDot) break;
        if (inSet(END_PUNCT, c)) foundDot = true;
        if (inSet(CLOSERS, c) && !inSet(`${END_PUNCT}${CLOSERS}`, t.at(tpos)))
          break;
        t.decl(pos);
      }

      const startLine = pos.line;
      for (;;) {
        // Find the end of the sentence.
        const c = t.at(pos);
        if (c === "" || (pos.col === 0 && t.startsParagraph(pos.line))) {
          if (dir === -1 && pos.line !== startLine) {
            pos.line++;
            pos.col = Math.min(pos.col, t.line(pos.line).length);
          }
          break;
        }
        if (inSet(END_PUNCT, c)) {
          const tpos = { ...pos };
          let r: number;
          do {
            r = t.inc(tpos);
            if (r === -1) break;
          } while (inSet(CLOSERS, t.at(tpos)));
          const next = r === -1 ? undefined : t.at(tpos);
          if (r === -1 || next === "" || isWhite(next ?? "")) {
            pos.line = tpos.line;
            pos.col = tpos.col;
            if (t.at(pos) === "") t.inc(pos);
            break;
          }
        }
        if (step(pos) === -1) {
          if (count > 0) return undefined;
          noskip = true;
          break;
        }
      }
    }

    // Skip white space.
    while (!noskip && isWhite(t.at(pos))) if (t.incl(pos) === -1) break;
  }
  return pos;
}

function findFirstBlank(t: Text, p: P): void {
  while (t.decl(p) !== -1) {
    if (!isWhite(t.at(p))) {
      t.incl(p);
      break;
    }
  }
}

/** `findsent_forward`: `cur` is at the start of a sentence (`atStart`) or in the blanks after one. */
function findSentenceForward(
  t: Text,
  count: number,
  atStart: boolean,
  cur: P,
): P {
  let pos = cur;
  while (count-- > 0) {
    pos = findSentence(t, 1, 1, pos) ?? pos;
    if (atStart) findFirstBlank(t, pos);
    if (count === 0 || atStart) t.decl(pos);
    atStart = !atStart;
  }
  return pos;
}

const same = (a: P, b: P): boolean => a.line === b.line && a.col === b.col;
const before = (a: P, b: P): boolean =>
  a.line < b.line || (a.line === b.line && a.col < b.col);

/** The character range from `start` to `end`, both ends in it, as a visual selection. */
function inclusive(t: Text, start: P, end: P): TypedRange {
  const text = t.line(end.line);
  return {
    type: "char",
    range: {
      startLineNumber: start.line,
      startColumn: start.col + 1,
      endLineNumber: end.line,
      endColumn:
        (end.col < text.length ? nextGrapheme(text, end.col) : text.length) + 1,
    },
  };
}

function sentence(
  ctx: TextObjectContext,
  cursor: Cursor,
  count: number,
  include: boolean,
): TypedRange | undefined {
  const t = new Text(ctx.buffer);
  const visual = isVisualMode(ctx.mode);
  const startPos: P = {
    line: cursor.head.lineNumber,
    col: cursor.head.column - 1,
  };
  const anchor: P = {
    line: cursor.anchor.lineNumber,
    col: cursor.anchor.column - 1,
  };
  let cur = findSentence(t, 1, 1, startPos) ?? { ...startPos };
  const pos: P = { ...startPos };
  let extend = visual && !same(startPos, anchor);

  for (;;) {
    if (extend && before(startPos, anchor)) {
      // The cursor is at the start of the selection: where is it? In the
      // blanks before a sentence, in a sentence (or just after it), or at
      // the start of one.
      let atStart = true;
      t.decl(pos);
      while (before(pos, cur)) {
        if (!isWhite(t.at(pos))) {
          atStart = false;
          break;
        }
        t.incl(pos);
      }
      if (!atStart) {
        cur = findSentence(t, -1, 1, cur) ?? cur;
        if (same(cur, startPos)) atStart = true;
        else cur = findSentence(t, 1, 1, cur) ?? cur; // inside one: its end
      }
      for (let n = include ? count * 2 : count; n > 0; n--) {
        if (atStart) findFirstBlank(t, cur);
        if (!atStart || (!include && !isWhite(t.at(cur))))
          cur = findSentence(t, -1, 1, cur) ?? cur;
        atStart = !atStart;
      }
      return inclusive(t, cur, anchor);
    }
    if (extend) {
      // The cursor is at the end of the selection.
      t.incl(pos);
      let atStart = true;
      if (!same(pos, cur)) {
        atStart = false;
        while (before(pos, cur)) {
          if (!isWhite(t.at(pos))) {
            atStart = true;
            break;
          }
          t.incl(pos);
        }
        if (atStart)
          cur = findSentence(t, -1, 1, cur) ?? cur; // in the sentence
        else cur = { ...startPos }; // in or before the blanks before a sentence
      }
      cur = findSentenceForward(t, include ? count * 2 : count, atStart, cur);
      return inclusive(t, anchor, cur);
    }

    // If the cursor started on a blank, is it just before the start of the next sentence?
    while (isWhite(t.at(pos))) t.incl(pos);
    let startBlank: boolean;
    if (same(pos, cur)) {
      startBlank = true;
      findFirstBlank(t, startPos);
    } else {
      startBlank = false;
      cur = findSentence(t, -1, 1, cur) ?? cur;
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
        if (isWhite(t.at(cur))) t.decl(cur);
      } else if (!isWhite(t.at(cur))) findFirstBlank(t, startPos);
    }

    if (visual) {
      // Avoid getting stuck with "is" on a single space before a sentence.
      if (same(startPos, cur)) {
        extend = true;
        continue;
      }
      return inclusive(t, startPos, cur);
    }

    // Include a newline after the sentence, if there is one.
    const end: P = { ...cur };
    const r = t.incl(end);
    const from = { lineNumber: startPos.line, column: startPos.col + 1 };
    if (r === -1) return inclusive(t, startPos, cur);
    return motionTarget(
      ctx.buffer,
      from,
      { lineNumber: end.line, column: end.col + 1 },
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
