/**
 * Word objects (`:help iw`, `aw`, `iW`, `aW`): `iw` takes a word or the
 * blanks between words as one unit, `aw` a word with the blanks after it
 * (or, with none, before it; on blanks, the blanks and the word after). A
 * count takes that many units, over line ends, where an empty line is a unit of
 * its own. In visual mode a selection longer than one character is extended
 * from its head by the same units, forward, or backward when the head is before
 * the anchor (`wordBackward`).
 */

import type { Mutable } from "../../../model/mutable";
import { graphemes } from "../../../model/graphemes";
import type { TextSpan } from "../../../model/textParts";
import type { ObjectKind } from "../parser";
import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { charClassAt, nextGrapheme } from "../text";
import { comparePos, selects, isVisual, type Cursor } from "../types";
import { charRange, afterGrapheme } from "../targets";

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
    const end = g.index + g.text.length;
    if (last && last.cls === cls) last.end = end;
    else
      out.push({
        line,
        start: g.index,
        end,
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
  const extending = isVisual(ctx.mode) && selects(cursor);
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
  // `count` units; of `aw` as many words (an empty line may stand for the
  // blanks before one) and the blanks after the last.
  let words = 0;
  const wants = () =>
    kind === "inner" ? units.length - first < count : words <= 2 * count;
  for (const { cls } of units.slice(first)) if (cls !== 0) words++;
  for (let l = line + 1; l <= lastLine && wants(); l++) {
    const more = unitsOfLine(buffer.getLineContent(l), l, big);
    for (const { cls } of more) if (cls !== 0) words++;
    units.push(...more);
  }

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
        // Blanks (over line ends, from an empty line too) and the word after
        // them, which an empty line is (`:help word`).
        while (units[i + 1]?.cls === 0) i++;
        const word = units[i + 1];
        if (!word) return undefined;
        last = word;
        endsInBlank = word.cls === -1;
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

  const endPos = { lineNumber: end.line, column: end.end + 1 };
  return charRange(
    extending
      ? cursor.anchor
      : { lineNumber: firstUnit.line, column: startOffset + 1 },
    // A selection that ends on an empty line takes that line: its break.
    isVisual(ctx.mode) && end.cls === -1
      ? afterGrapheme(buffer, endPos)
      : endPos,
  );
}

/** An empty line's unit is at its start. */
const unitAt = (units: readonly WordUnit[], offset: number): number =>
  units.findIndex((u) =>
    u.cls === -1 ? offset === 0 : offset >= u.start && offset < u.end,
  );

/**
 * A selection whose head is before its anchor, extended backward from the head
 * by `count` units (Vim's `current_word` with the cursor at the start of the
 * Visual area): one character back, then to the start of the unit there (`iw`);
 * for `aw`, of the blanks before a word or of the word before blanks. Blanks
 * over a line end are one run.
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
  const text = buffer.getLineContent(line);
  const own = unitsOfLine(text, line, big);
  // Past the line's end (`$`): the unit before it is the first one back.
  if (text !== "" && offset >= text.length)
    own.push({ line, start: offset, end: offset + 1, cls: 0 });
  const at = unitAt(own, offset);
  if (at < 0) return undefined;
  // From the head's backward: `back[0]` is the head's.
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
      head = runStart(j) + 1;
      if (!get(head)) return undefined;
    } else {
      head = get(j + 1)?.cls === 0 ? runStart(j + 1) : j;
    }
    cur = head;
    headOffset = back[cur].start;
  }
  const start = back[cur];
  return charRange(
    { lineNumber: start.line, column: start.start + 1 },
    afterGrapheme(buffer, cursor.anchor),
  );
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
