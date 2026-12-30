/**
 * Tag block objects `it` and `at` (`:help tag-blocks`). The tags are read as
 * Vim reads them: names match without regard to case, an unmatched tag is
 * ignored. A cursor on a tag belongs to that tag's element.
 *
 * In visual mode a selection that is not yet bigger than the object grows to
 * the next one: `it` on the inner text of an element selects the element
 * (`at`), and then the inner text of the one around it.
 */

import { graphemes } from "../../../model/graphemes";
import { type TextSpan, isSpanIn } from "../../../model/textParts";
import type { TextObjectContext, TypedRange } from "../context";
import { defineTextObject } from "../registry";
import { joinedLines } from "../search";
import type { Cursor } from "../types";
import { charRange } from "../targets";

interface Element {
  readonly open: TextSpan;
  readonly close: TextSpan;
}

/** A tag: `<name …>` (not `<x/>`, not `<!…>`) or `</name>`. */
const TAG = /<(\/?)([^ \t\n>/!][^ \t\n>/]*)(?:[ \t\n][^>]*)?>/g;

/** Those with both tags, in the order of their start tags. */
function elementsOf(text: string): Element[] {
  const stack: (TextSpan & { readonly name: string })[] = [];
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
    out.push({ open, close: { start, end } });
  }
  return out.sort((a, b) => a.open.start - b.open.start);
}

const innerOf = (e: Element): TextSpan => ({
  start: e.open.end,
  end: e.close.start,
});
const aroundOf = (e: Element): TextSpan => ({
  start: e.open.start,
  end: e.close.end,
});
const same = (a: TextSpan, b: TextSpan): boolean =>
  a.start === b.start && a.end === b.end;
const grows = (a: TextSpan, b: TextSpan): boolean =>
  isSpanIn(b, a) && !same(a, b);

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
  let selection: TextSpan | undefined;
  if (selected) {
    const last = Math.max(a, h);
    const at = o.pos(last);
    const line = ctx.buffer.getLineContent(at.lineNumber);
    const g = graphemes(line).find((x) => x.index === at.column - 1);
    selection = { start: first, end: last + (g ? g.text.length : 1) };
  }
  // Around the (start of the) cursor, the innermost first.
  const enclosing = elements
    .filter((e) => e.open.start <= first && first < e.close.end)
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
    return charRange(s, t);
  }
  return undefined;
}

export const tag = defineTextObject({
  id: "tag",
  keys: ["t"],
  run: (ctx, cursor, count, kind) =>
    tagObject(ctx, cursor, count, kind === "around"),
});
