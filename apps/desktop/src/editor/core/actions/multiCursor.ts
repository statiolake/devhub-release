/**
 * Making cursors (`docs/editor.md` "Multiple cursors"). `<Esc>` collapsing is
 * the engine's; Alt+click is the page's mouse.
 *
 * The word is taken as `*` takes it. The cursor added is the primary, and sits
 * at the same place in its match as the primary did in its own. The search goes
 * on from the primary's match, around the end of the buffer, past the matches
 * that hold a cursor.
 */

import { posKey, rangeStart } from "../types";
import { vimError } from "../../../model/vimErrors";
import type { ChangeContext, AfterChange } from "../context";
import { offMac, onMac } from "../entryKeys";
import { defineAction } from "../registry";
import { primarySelection, startOf, targetText } from "../targets";
import { keywordAt, wordPattern } from "../text";
import type { Cursor, Pos } from "../types";
import { primaryOf, comparePos, order } from "../types";
import { ringPlace } from "../../../model/ringPlace";
import { hasLine } from "../buffer";
import { matchesIn } from "../search";
import { allLines } from "../lineSpans";

interface Target {
  readonly text: string;
  /** The text is a keyword word, which only matches as a whole word. */
  readonly whole: boolean;
  /** The first character of its match. */
  readonly at: Pos;
}

function targetOf(ctx: ChangeContext): Target | undefined {
  const primary = primaryOf(ctx.cursors);
  const selection = primarySelection(ctx);
  if (selection !== undefined) {
    if (
      selection.type === "block" ||
      primary.anchor.lineNumber !== primary.head.lineNumber
    )
      return undefined;
    // One line, without the line break `$` takes with it.
    const [text] = targetText(ctx.buffer, selection);
    return text.length === 0
      ? undefined
      : { text, whole: false, at: startOf(selection) };
  }
  const line = ctx.buffer.getLineContent(primary.head.lineNumber);
  const word = keywordAt(line, primary.head.column - 1);
  if (word === undefined) return undefined;
  return {
    text: word.text,
    whole: word.keyword,
    at: { lineNumber: primary.head.lineNumber, column: word.start + 1 },
  };
}

function matchesOf(ctx: ChangeContext, target: Target): Pos[] {
  const pattern = wordPattern(target.text, target.whole);
  return matchesIn(
    ctx.buffer,
    { pattern, matchCase: true },
    allLines(ctx.buffer),
  ).map(rangeStart);
}

const place = (c: Cursor): AfterChange => ({
  head: c.head,
  anchor: c.anchor,
  wantX: c.wantX,
});

function cursorAt(primary: Cursor, target: Target, match: Pos): AfterChange {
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

function holds(ctx: ChangeContext, target: Target, at: Pos): boolean {
  return ctx.cursors.cursors.some((c) => {
    const [p] = order(c.anchor, c.head);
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
    ctx.error(vimError.noStringUnderCursor);
    return;
  }
  const primary = primaryOf(ctx.cursors);
  const matches = matchesOf(ctx, target);
  const places: AfterChange[] = ctx.cursors.cursors.map(place);
  const taken = new Set<string>();
  const free = (m: Pos) => !holds(ctx, target, m) && !taken.has(posKey(m));
  const take = (m: Pos) => {
    taken.add(posKey(m));
    places.push(cursorAt(primary, target, m));
  };
  if (all) {
    for (const m of matches) {
      if (!free(m)) continue;
      take(m);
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
    const m = matches[ringPlace(from + step, matches.length)];
    if (!free(m)) continue;
    take(m);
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
    if (!hasLine(ctx.buffer, l)) break;
    lines.push(l);
  }
  if (lines.length === 0) {
    ctx.fail();
    return;
  }
  const x = primaryOf(ctx.cursors).wantX;
  const places: AfterChange[] = [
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
