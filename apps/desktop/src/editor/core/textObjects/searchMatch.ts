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

import { vimError } from "../../../model/vimErrors";
import type { CommandContext, Pos, TypedRange } from "../context";
import { wrapscan } from "../options/search";
import { defineAction, defineTextObject } from "../registry";
import {
  findMatch,
  matchBegunBy,
  moveChars,
  patternOf,
  patternShown,
  casedFor,
} from "../search";
import {
  comparePos,
  isEmptyRange,
  isVisual,
  rangeEnd,
  rangeStart,
  type Range,
} from "../types";
import { charRange } from "../targets";

/** The `count`-th match from `from` for `gn` (`backwards`: `gN`), the one under it first; `undefined` with the error given. */
export function matchAt(
  ctx: CommandContext,
  from: Pos,
  count: number,
  backwards: boolean,
): Range | undefined {
  const last = patternOf(ctx);
  if ("error" in last) {
    ctx.error(last.error);
    return undefined;
  }
  const search = casedFor(ctx, last);
  const wrap = ctx.option(wrapscan);
  const notFound = () => {
    ctx.error(vimError.notFound(patternShown(last)));
    return undefined;
  };
  // The match the cursor is on.
  const onIt = matchBegunBy(ctx.buffer, search, from);
  let match: Range | undefined =
    onIt !== undefined && comparePos(rangeEnd(onIt), from) > 0
      ? onIt
      : undefined;
  let remaining = count;
  if (match !== undefined) remaining--;
  let at = match === undefined ? from : rangeStart(match);
  for (; remaining > 0; remaining--) {
    const found = findMatch(ctx.buffer, search, at, backwards, wrap);
    if (found === undefined) return notFound();
    match = found.match;
    at = rangeStart(match);
  }
  if (match === undefined) return notFound();
  if (isEmptyRange(match)) {
    ctx.fail();
    return undefined;
  }
  return match;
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
      const matchStart = rangeStart(match);
      const matchEnd = rangeEnd(match);
      if (!isVisual(ctx.mode)) return charRange(matchStart, matchEnd);
      // the selection extends from its anchor to the match
      const anchorEnd = moveChars(ctx.buffer, cursor.anchor, 1);
      const start =
        comparePos(cursor.anchor, matchStart) < 0 ? cursor.anchor : matchStart;
      const end = comparePos(anchorEnd, matchEnd) > 0 ? anchorEnd : matchEnd;
      return charRange(start, end);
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
          anchor: rangeStart(match),
          head: moveChars(ctx.buffer, rangeEnd(match), -1),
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
