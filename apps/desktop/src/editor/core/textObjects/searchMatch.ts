/**
 * `gn` and `gN` (`:help gn`): the next (previous) match of the last search,
 * as a text object bound on its bare keys after an operator and in visual
 * mode (`TextObjectSpec.bare`), and as a command in normal mode that
 * selects it.
 *
 * - A match the cursor is on is the one taken; otherwise `gn` takes the next
 *   match, `gN` the previous one (`editor.wrap_scan` going around the buffer). A
 *   count takes the count-th.
 * - After an operator the match is the target (`dgn`, `cgn`), so `.`
 *   repeats it on the next match: `cgnX<Esc>..`.
 * - In visual mode the selection extends from its anchor to the match
 *   (whichever side it is on), `gn` looking from past the head, so `gngn`
 *   takes the next match too; in normal mode `gn` `gN` start characterwise
 *   visual mode on the match. Not Vim's: after visual `gN` the head is the
 *   selection's end, not the match's start (a text object's range sets the
 *   anchor at its start), so `gNgN` does not go on to the match before.
 * - No last search is `E35`; no match at all is `E486`. An empty match is
 *   no target: the command fails.
 *
 * Every cursor takes its own match (`editor.md` "Multiple cursors").
 */

import type { CommandContext, Pos, Range, TypedRange } from "../context";
import { ignorecase, smartcase, wrapscan } from "../options/s1";
import { defineAction, defineTextObject } from "../registry";
import {
  findMatch,
  lastSearch,
  moveChars,
  regexError,
  searchMatchCase,
  type Match,
} from "../search";
import { isVisual } from "../cursors";
import { comparePos } from "../types";

/** The `count`-th match from `from` for `gn` (`backwards`: `gN`), the one under it first; `undefined` with the error given. */
export function matchAt(
  ctx: CommandContext,
  from: Pos,
  count: number,
  backwards: boolean,
): Match | undefined {
  const last = ctx.get(lastSearch);
  if (last === undefined) {
    ctx.error("E35: 以前の検索パターンがありません");
    return undefined;
  }
  const { pattern } = last;
  const invalid = regexError(pattern);
  if (invalid !== undefined) {
    ctx.error(`E383: 検索パターンが正しくありません: ${pattern} (${invalid})`);
    return undefined;
  }
  const matchCase = searchMatchCase(
    last,
    ctx.option(ignorecase),
    ctx.option(smartcase),
  );
  const wrap = ctx.option(wrapscan);
  const notFound = () => {
    ctx.error(`E486: 見つかりません: ${pattern}`);
    return undefined;
  };
  // The match the cursor is on: the last one starting at or before it
  // (`findMatch` looks before an offset; one past the cursor is enough).
  const onIt = findMatch(
    ctx.buffer,
    pattern,
    matchCase,
    { lineNumber: from.lineNumber, column: from.column + 1 },
    true,
    false,
  );
  let match: Match | undefined =
    onIt !== undefined && comparePos(onIt.match.end, from) > 0
      ? onIt.match
      : undefined;
  let remaining = count;
  if (match !== undefined) remaining--;
  let at = match?.start ?? from;
  for (; remaining > 0; remaining--) {
    const found = findMatch(
      ctx.buffer,
      pattern,
      matchCase,
      at,
      backwards,
      wrap,
    );
    if (found === undefined) return notFound();
    match = found.match;
    at = match.start;
  }
  if (match === undefined) return notFound();
  if (comparePos(match.start, match.end) === 0) {
    ctx.fail();
    return undefined;
  }
  return match;
}

function range(start: Pos, end: Pos): Range {
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

function defineObject(id: string, key: string, backwards: boolean) {
  return defineTextObject({
    id,
    keys: [key],
    bare: true,
    run(ctx, cursor, count): TypedRange | undefined {
      // In visual mode `gn` looks from past the head, so `gngn` goes on to
      // the next match (Vim's current_search).
      const from =
        isVisual(ctx.mode) && !backwards
          ? moveChars(ctx.buffer, cursor.head, 1)
          : cursor.head;
      const match = matchAt(ctx, from, count, backwards);
      if (match === undefined) return undefined;
      if (!isVisual(ctx.mode)) {
        return { type: "char", range: range(match.start, match.end) };
      }
      // the selection extends from its anchor to the match
      const anchorEnd = moveChars(ctx.buffer, cursor.anchor, 1);
      const start =
        comparePos(cursor.anchor, match.start) < 0
          ? cursor.anchor
          : match.start;
      const end = comparePos(anchorEnd, match.end) > 0 ? anchorEnd : match.end;
      return { type: "char", range: range(start, end) };
    },
  });
}

export const searchMatchNext = defineObject("searchMatchNext", "gn", false);
export const searchMatchPrevious = defineObject(
  "searchMatchPrevious",
  "gN",
  true,
);

function defineSelect(
  id: string,
  key: string,
  backwards: boolean,
  title: string,
  english: string,
) {
  return defineAction({
    id,
    title,
    english,
    keys: [key],
    run(ctx, count) {
      const places = ctx.cursors.cursors.map((c) => {
        const match = matchAt(ctx, c.head, count, backwards);
        if (match === undefined) return undefined;
        return {
          anchor: match.start,
          head: moveChars(ctx.buffer, match.end, -1),
        };
      });
      if (places.every((p) => p === undefined)) {
        ctx.fail();
        return;
      }
      ctx.placeCursors(
        places.map((p, i) => {
          const c = ctx.cursors.cursors[i];
          return p ?? { anchor: c.head, head: c.head };
        }),
        ctx.cursors.primary,
      );
      ctx.enterMode("visual");
    },
  });
}

export const selectMatchNext = defineSelect(
  "selectMatchNext",
  "gn",
  false,
  "次の検索一致を選択",
  "Select Next Match",
);
export const selectMatchPrevious = defineSelect(
  "selectMatchPrevious",
  "gN",
  true,
  "前の検索一致を選択",
  "Select Previous Match",
);
