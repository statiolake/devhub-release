/**
 * Word objects (`:help iw`, `aw`, `iW`, `aW`): `iw` takes a word or the
 * blanks between words as one unit, `aw` a word with the blanks after it
 * (or, with none, before it; on blanks, the blanks and the word after). A
 * count takes that many units, over line ends, where an empty line is a
 * unit of its own. In visual mode a selection longer than one character is
 * extended from its head by the same units, as Vim's `current_word` does:
 * forward, or backward when the head is before the anchor (`iw` to the
 * start of the unit before the head; `aw` a word with the blanks before it,
 * or blanks with the word before them).
 */

import type { Mutable } from "../../../model/mutable";
import { graphemes } from "../../../model/graphemes";
import type { TextSpan } from "../../../model/textParts";
import type { ObjectKind } from "../parser";
import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { charClassAt, nextGrapheme } from "../text";
import { comparePos, isVisual, type Cursor } from "../types";

/** A run of one class on a line: a word, the punctuation, blanks, or an empty line (`cls` -1). */
interface WordUnit extends TextSpan {
  readonly line: number;
  /** 0 for blanks, -1 for an empty line, else the word class. */
  readonly cls: number;
}

function unitsOfLine(text: string, line: number, big: boolean): WordUnit[] {
  if (text.length === 0) return [{ line, start: 0, end: 0, cls: -1 }];
  const out: Mutable<WordUnit>[] = [];
  for (const g of graphemes(text)) {
    const cls = charClassAt(text, g.index, big);
    const last = out.at(-1);
    if (last && last.cls === cls) last.end = g.index + g.text.length;
    else
      out.push({
        line,
        start: g.index,
        end: g.index + g.text.length,
        cls,
      });
  }
  return out;
}

function wordObject(
  ctx: TextObjectContext,
  cursor: Cursor,
  count: number,
  kind: ObjectKind,
  big: boolean,
): TypedRange | undefined {
  const buffer = ctx.buffer;
  const lastLine = buffer.getLineCount();
  const extending =
    isVisual(ctx.mode) && comparePos(cursor.anchor, cursor.head) !== 0;
  if (extending && comparePos(cursor.head, cursor.anchor) < 0)
    return wordBackward(ctx, cursor, count, kind, big);

  let line = cursor.head.lineNumber;
  let text = buffer.getLineContent(line);
  let offset = cursor.head.column - 1;
  if (extending) {
    offset = nextGrapheme(text, offset);
    if (offset >= text.length) {
      // Past the last character: on to the next line, where an empty one is a unit.
      if (line === lastLine) return undefined;
      line++;
      text = buffer.getLineContent(line);
      offset = 0;
    }
  }

  const units = unitsOfLine(text, line, big);
  const first = unitAt(units, offset);
  if (first < 0) return undefined;
  if (extending && units[first].start < offset)
    units[first] = { ...units[first], start: offset };
  const need = 2 * count + 2;
  for (let l = line + 1; l <= lastLine && units.length - first < need; l++)
    units.push(...unitsOfLine(buffer.getLineContent(l), l, big));

  const firstUnit = units[first];
  let startOffset = firstUnit.start;
  let end: WordUnit;

  if (kind === "inner") {
    if (first + count > units.length) return undefined;
    end = units[first + count - 1];
  } else {
    let i = first;
    let endsInBlank = false;
    let last = firstUnit;
    for (let n = 0; n < count; n++) {
      const u = units[i];
      if (!u) return undefined;
      if (u.cls <= 0) {
        // Blanks (over line ends and empty lines) and the word after them.
        while ((units[i + 1]?.cls ?? 1) <= 0) i++;
        const word = units[i + 1];
        if (!word) return undefined;
        last = word;
        endsInBlank = false;
        i += 2;
      } else {
        const blanks = units[i + 1];
        if (blanks?.cls === 0 && blanks.line === u.line) {
          last = blanks;
          endsInBlank = true;
          i += 2;
        } else {
          last = u;
          endsInBlank = false;
          i += 1;
        }
      }
    }
    end = last;
    // No blanks after: take those before the word, but not an indent.
    if (!extending && firstUnit.cls > 0 && !endsInBlank && first > 0) {
      const before = units[first - 1];
      if (
        before.cls === 0 &&
        before.line === firstUnit.line &&
        before.start > 0
      )
        startOffset = before.start;
    }
  }

  return {
    type: "char",
    range: {
      startLineNumber: extending ? cursor.anchor.lineNumber : firstUnit.line,
      startColumn: extending ? cursor.anchor.column : startOffset + 1,
      endLineNumber: end.line,
      endColumn: end.end + 1,
    },
  };
}

/** Which of a line's units the character at `offset` is in: an empty line's one is at its start. */
const unitAt = (units: readonly WordUnit[], offset: number): number =>
  units.findIndex((u) =>
    u.cls === -1 ? offset === 0 : offset >= u.start && offset < u.end,
  );

/**
 * A selection whose head is before its anchor, extended backward from the
 * head by `count` units (Vim's `current_word` with the cursor at the start
 * of the Visual area): one character back, then to the start of the unit
 * there (`iw`); for `aw`, of the blanks before a word or of the word before
 * blanks. Blanks over a line end are one run; an empty line is a unit.
 */
function wordBackward(
  ctx: TextObjectContext,
  cursor: Cursor,
  count: number,
  kind: ObjectKind,
  big: boolean,
): TypedRange | undefined {
  const buffer = ctx.buffer;
  let line = cursor.head.lineNumber;
  const offset = cursor.head.column - 1;
  const own = unitsOfLine(buffer.getLineContent(line), line, big);
  const at = unitAt(own, offset);
  if (at < 0) return undefined;
  // The units from the head's backward: `back[0]` is the head's.
  const back = own.slice(0, at + 1).reverse();
  const get = (i: number): WordUnit | undefined => {
    while (back.length <= i && line > 1) {
      line--;
      back.push(
        ...unitsOfLine(buffer.getLineContent(line), line, big).reverse(),
      );
    }
    return back[i];
  };
  /** The last (in the text, first) unit of the blank run unit `i` is in, over line ends. */
  const runStart = (i: number): number => {
    while (get(i + 1)?.cls === 0) i++;
    return i;
  };

  let cur = 0;
  let headOffset = offset;
  for (let n = 0; n < count; n++) {
    // One character back: in the head's unit still, or in the one before.
    const j =
      back[cur].cls !== -1 && headOffset > back[cur].start ? cur : cur + 1;
    const u = get(j);
    if (!u) return undefined;
    let head: number;
    if (kind === "inner") head = u.cls === 0 ? runStart(j) : j;
    else if (u.cls === 0) {
      // Blanks, and the word before them.
      head = runStart(j) + 1;
      if (!get(head)) return undefined;
    } else {
      // A word, and the blanks before it.
      head = get(j + 1)?.cls === 0 ? runStart(j + 1) : j;
    }
    cur = head;
    headOffset = back[cur].start;
  }
  const anchorText = buffer.getLineContent(cursor.anchor.lineNumber);
  const start = back[cur];
  return {
    type: "char",
    range: {
      startLineNumber: start.line,
      startColumn: start.start + 1,
      endLineNumber: cursor.anchor.lineNumber,
      endColumn: nextGrapheme(anchorText, cursor.anchor.column - 1) + 1,
    },
  };
}

export const word = defineTextObject({
  id: "word",
  keepsDirection: true,
  keys: ["w"],
  run: (ctx, cursor, count, kind) =>
    wordObject(ctx, cursor, count, kind, false),
});

export const bigWord = defineTextObject({
  id: "bigWord",
  keepsDirection: true,
  keys: ["W"],
  run: (ctx, cursor, count, kind) => wordObject(ctx, cursor, count, kind, true),
});
