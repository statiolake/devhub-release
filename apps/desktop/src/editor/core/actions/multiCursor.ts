/**
 * Making cursors (`docs/editor.md` "Multiple cursors"; Vim has none of
 * these keys): `gb` `gB`, and VS Code's chords by platform: on the Mac
 * `<D-d>` `<D-S-l>` `<D-M-Down>` `<D-M-Up>`; on Windows and Linux
 * `<C-S-l>`, and `<C-M-Down>` `<C-M-Up>` on Windows, `<M-S-Down>`
 * `<M-S-Up>` on Linux (whose desktops take Control-Alt and an arrow). VS
 * Code's `<C-d>` is Vim's half page down there: `gb` is the key.
 * (`<Esc>` collapsing is the engine's; Alt+click is the page's mouse.)
 *
 * - `gb` adds a cursor at the next match of the word under the primary
 *   cursor (the keyword under or after it, else the run of non-blanks, as
 *   `*` takes it), as a whole word. In visual mode it is the primary's
 *   selected text instead, as typed (a selection of `fo` finds the `fo` of
 *   `foobar`); a selection over several lines, or a block, fails. The new
 *   cursor is the primary, and sits at the same place in its match as the
 *   primary does in its own (a selection has the same shape). The search
 *   goes forward from the primary's match, around the end of the buffer,
 *   and skips the matches that already hold a cursor. It fails when none is
 *   left. A count adds that many cursors.
 * - `gB` adds a cursor at every match that holds none; the primary stays.
 * - `addCursorBelow` `addCursorAbove` add a cursor on the line below the lowest
 *   cursor / above the highest, at the primary's curswant. The new cursor is
 *   the primary. A count adds that many lines; it fails with none to add.
 */

import type { ChangeContext, Place } from "../context";
import { defineAction, offMac, onMac } from "../registry";
import { charClassAt, graphemes, isBlank, isKeywordClass } from "../text";
import type { Cursor, Pos } from "../types";
import { comparePos } from "../types";

/** What the cursors are looking for, and where it was found. */
interface Target {
  readonly text: string;
  /** The text is a keyword word, which only matches as a whole word. */
  readonly whole: boolean;
  /** Where it was found: the first character of its match. */
  readonly at: Pos;
}

/** The keyword under or after `offset` (else the run of non-blanks): its start and end offsets. */
function wordAt(
  text: string,
  offset: number,
): { start: number; end: number } | undefined {
  let k = offset;
  while (k < text.length && !isKeywordClass(charClassAt(text, k, false))) k++;
  if (k < text.length) {
    const cls = charClassAt(text, k, false);
    let s = k;
    let e = k;
    while (s > 0 && charClassAt(text, s - 1, false) === cls) s--;
    while (e < text.length && charClassAt(text, e, false) === cls) e++;
    return { start: s, end: e };
  }
  let c = offset;
  while (c < text.length && isBlank(text[c])) c++;
  if (c >= text.length) return undefined;
  let s = c;
  let e = c;
  while (s > 0 && !isBlank(text[s - 1])) s--;
  while (e < text.length && !isBlank(text[e])) e++;
  return { start: s, end: e };
}

const startOf = (c: Cursor): Pos =>
  comparePos(c.anchor, c.head) <= 0 ? c.anchor : c.head;

/** What `gb` looks for: the word under the primary, or its selected text. */
function targetOf(ctx: ChangeContext): Target | undefined {
  const primary = ctx.cursors.cursors[ctx.cursors.primary];
  if (ctx.mode === "visualBlock") return undefined;
  if (ctx.mode === "visual" || ctx.mode === "visualLine") {
    const start = startOf(primary);
    const end =
      comparePos(primary.anchor, primary.head) <= 0
        ? primary.head
        : primary.anchor;
    if (start.lineNumber !== end.lineNumber) return undefined;
    const line = ctx.buffer.getLineContent(start.lineNumber);
    if (ctx.mode === "visualLine") {
      return line.length === 0
        ? undefined
        : {
            text: line,
            whole: false,
            at: { lineNumber: start.lineNumber, column: 1 },
          };
    }
    const last = graphemes(line).find((g) => g.index >= end.column - 1);
    const stop =
      last === undefined ? line.length : last.index + last.text.length;
    const text = line.slice(start.column - 1, stop);
    return text.length === 0 ? undefined : { text, whole: false, at: start };
  }
  const line = ctx.buffer.getLineContent(primary.head.lineNumber);
  const word = wordAt(line, primary.head.column - 1);
  if (word === undefined) return undefined;
  return {
    text: line.slice(word.start, word.end),
    whole: isKeywordClass(charClassAt(line, word.start, false)),
    at: { lineNumber: primary.head.lineNumber, column: word.start + 1 },
  };
}

/** Every match of the target, in buffer order (the start of each). */
function matchesOf(ctx: ChangeContext, target: Target): Pos[] {
  const found: Pos[] = [];
  const n = target.text.length;
  const first = charClassAt(target.text, 0, false);
  const lastIndex = graphemes(target.text).at(-1)?.index ?? 0;
  const last = charClassAt(target.text, lastIndex, false);
  for (let l = 1; l <= ctx.buffer.getLineCount(); l++) {
    const line = ctx.buffer.getLineContent(l);
    for (let i = line.indexOf(target.text); i >= 0; ) {
      const ok =
        !target.whole ||
        ((i === 0 || charClassAt(line, i - 1, false) !== first) &&
          (i + n >= line.length || charClassAt(line, i + n, false) !== last));
      if (ok) {
        found.push({ lineNumber: l, column: i + 1 });
        i = line.indexOf(target.text, i + n);
      } else {
        i = line.indexOf(target.text, i + 1);
      }
    }
  }
  return found;
}

const place = (c: Cursor): Place => ({
  head: c.head,
  anchor: c.anchor,
  wantX: c.wantX,
});

/** The cursor of the primary, moved from the target's match to `match`. */
function cursorAt(primary: Cursor, target: Target, match: Pos): Place {
  const dLine = match.lineNumber - target.at.lineNumber;
  const dCol = match.column - target.at.column;
  const shift = (p: Pos): Pos => ({
    lineNumber: p.lineNumber + dLine,
    column: Math.max(1, p.column + dCol),
  });
  // A word the primary is before (`|  foo`) puts the cursor at the match's start.
  const fix = (p: Pos): Pos =>
    comparePos(p, target.at) < 0 ? match : shift(p);
  return { head: fix(primary.head), anchor: fix(primary.anchor) };
}

/** Whether a cursor of the set is already on the match at `at`. */
function holds(ctx: ChangeContext, target: Target, at: Pos): boolean {
  return ctx.cursors.cursors.some((c) => {
    const p = startOf(c);
    return (
      p.lineNumber === at.lineNumber &&
      p.column >= at.column &&
      p.column < at.column + target.text.length
    );
  });
}

function addMatch(ctx: ChangeContext, count: number, all: boolean): void {
  const target = targetOf(ctx);
  if (target === undefined) {
    ctx.error("E348: カーソルの位置に文字列がありません");
    return;
  }
  const primary = ctx.cursors.cursors[ctx.cursors.primary];
  const matches = matchesOf(ctx, target);
  const places: Place[] = ctx.cursors.cursors.map(place);
  const taken = new Set<string>();
  const key = (p: Pos) => `${String(p.lineNumber)}:${String(p.column)}`;
  const free = (m: Pos) => !holds(ctx, target, m) && !taken.has(key(m));
  if (all) {
    for (const m of matches) {
      if (!free(m)) continue;
      taken.add(key(m));
      places.push(cursorAt(primary, target, m));
    }
    if (places.length === ctx.cursors.cursors.length) {
      ctx.fail();
      return;
    }
    ctx.placeCursors(places, ctx.cursors.primary);
    return;
  }
  let from = matches.findIndex((m) => comparePos(m, target.at) >= 0);
  if (from < 0) from = 0;
  // `from` is the primary's own match; the search goes on after it, around.
  let added = 0;
  for (let step = 1; step <= matches.length && added < count; step++) {
    const m = matches[(from + step) % matches.length];
    if (!free(m)) continue;
    taken.add(key(m));
    places.push(cursorAt(primary, target, m));
    added++;
  }
  if (added === 0) {
    ctx.fail();
    return;
  }
  ctx.placeCursors(places, places.length - 1);
}

export const addCursorAtNextMatch = defineAction({
  id: "addCursorAtNextMatch",
  title: "次に一致する箇所にカーソルを追加",
  english: "Add Cursor at Next Match",
  keys: ["gb", onMac("<D-d>")],
  modes: ["normal", "visual"],
  run(ctx, count) {
    addMatch(ctx, count, false);
  },
});

export const addCursorsAtAllMatches = defineAction({
  id: "addCursorsAtAllMatches",
  title: "一致する箇所すべてにカーソルを追加",
  english: "Add Cursors at All Matches",
  keys: ["gB", onMac("<D-S-l>"), offMac("<C-S-l>")],
  modes: ["normal", "visual"],
  run(ctx) {
    addMatch(ctx, 1, true);
  },
});

function addLines(ctx: ChangeContext, count: number, down: boolean): void {
  const heads = ctx.cursors.cursors.map((c) => c.head.lineNumber);
  const edge = down ? Math.max(...heads) : Math.min(...heads);
  const lines: number[] = [];
  for (let i = 1; i <= count; i++) {
    const l = edge + (down ? i : -i);
    if (l < 1 || l > ctx.buffer.getLineCount()) break;
    lines.push(l);
  }
  if (lines.length === 0) {
    ctx.fail();
    return;
  }
  const x = ctx.cursors.cursors[ctx.cursors.primary].wantX;
  const places: Place[] = [
    ...ctx.cursors.cursors.map(place),
    ...lines.map((lineNumber) => ({ lineNumber, x })),
  ];
  ctx.placeCursors(places, places.length - 1);
}

export const addCursorBelow = defineAction({
  id: "addCursorBelow",
  title: "下の行にカーソルを追加",
  english: "Add Cursor Below",
  keys: [
    onMac("<D-M-Down>"),
    { keys: "<C-M-Down>", on: ["windows"] },
    { keys: "<M-S-Down>", on: ["linux"] },
  ],
  run(ctx, count) {
    addLines(ctx, count, true);
  },
});

export const addCursorAbove = defineAction({
  id: "addCursorAbove",
  title: "上の行にカーソルを追加",
  english: "Add Cursor Above",
  keys: [
    onMac("<D-M-Up>"),
    { keys: "<C-M-Up>", on: ["windows"] },
    { keys: "<M-S-Up>", on: ["linux"] },
  ],
  run(ctx, count) {
    addLines(ctx, count, false);
  },
});
