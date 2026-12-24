/**
 * Tag block objects `it` and `at` (`:help tag-blocks`): the text between a
 * start tag and its end tag, and the whole element. The tags are read as
 * Vim reads them: names match without regard to case, `<x/>` and `<!…>` are
 * not tags, an unmatched tag is ignored. A cursor on a tag belongs to that
 * tag's element. A count goes out that many elements. In visual mode a
 * selection that is not yet bigger than the object grows to the next one:
 * `it` on the inner text of an element selects the element (`at`), and then
 * the inner text of the one around it.
 */

import { range } from "../types";
import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { joinedLines } from "../search";
import type { Cursor } from "../types";
import { graphemes } from "../text";

interface Element {
  readonly openStart: number;
  readonly openEnd: number;
  readonly closeStart: number;
  readonly closeEnd: number;
}

/** A tag: `<name …>` (not `<x/>`, not `<!…>`) or `</name>`. */
const TAG = /<(\/?)([^\s>/!][^\s>/]*)(?:\s[^>]*)?>/g;

/** Every element of the text with both its tags, in the order its start tag comes. */
function elementsOf(text: string): Element[] {
  const stack: { name: string; start: number; end: number }[] = [];
  const out: Element[] = [];
  for (const m of text.matchAll(TAG)) {
    const name = m[2].toLowerCase();
    const start = m.index;
    const end = start + m[0].length;
    if (m[1] === "") {
      if (!m[0].endsWith("/>")) stack.push({ name, start, end });
      continue;
    }
    let at = stack.length - 1;
    while (at >= 0 && stack[at].name !== name) at--;
    if (at < 0) continue;
    const open = stack[at];
    stack.length = at;
    out.push({
      openStart: open.start,
      openEnd: open.end,
      closeStart: start,
      closeEnd: end,
    });
  }
  return out.sort((a, b) => a.openStart - b.openStart);
}

interface Span {
  readonly start: number;
  readonly end: number;
}

const innerOf = (e: Element): Span => ({
  start: e.openEnd,
  end: e.closeStart,
});
const aroundOf = (e: Element): Span => ({
  start: e.openStart,
  end: e.closeEnd,
});
const same = (a: Span, b: Span): boolean =>
  a.start === b.start && a.end === b.end;
/** `a` covers all of `b` and is not `b`. */
const grows = (a: Span, b: Span): boolean =>
  a.start <= b.start && a.end >= b.end && !same(a, b);

function tagObject(
  ctx: TextObjectContext,
  cursor: Cursor,
  count: number,
  around: boolean,
): TypedRange | undefined {
  const o = joinedLines(ctx.buffer);
  const elements = elementsOf(o.value);
  const a = o.offset(cursor.anchor);
  const h = o.offset(cursor.head);
  const selected = a !== h;
  const first = Math.min(a, h);
  let selection: Span | undefined;
  if (selected) {
    const last = Math.max(a, h);
    const at = o.pos(last);
    const line = ctx.buffer.getLineContent(at.lineNumber);
    const g = graphemes(line).find((x) => x.index === at.column - 1);
    selection = { start: first, end: last + (g ? g.text.length : 1) };
  }
  // The elements around the (start of the) cursor, the innermost first.
  const enclosing = elements
    .filter((e) => e.openStart <= first && first < e.closeEnd)
    .reverse();
  for (let level = count - 1; level < enclosing.length; level++) {
    const e = enclosing[level];
    let span = around ? aroundOf(e) : innerOf(e);
    if (selection) {
      if (!around && same(span, selection)) span = aroundOf(e);
      if (!grows(span, selection)) continue;
    }
    const s = o.pos(span.start);
    const t = o.pos(span.end);
    return {
      type: "char",
      range: range(s, t),
    };
  }
  return undefined;
}

export const tag = defineTextObject({
  id: "tag",
  keys: ["t"],
  run: (ctx, cursor, count, kind) =>
    tagObject(ctx, cursor, count, kind === "around"),
});
