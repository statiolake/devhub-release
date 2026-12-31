/**
 * `gn` and `gN` (`:help gn`): a text object bound on its bare keys after an
 * operator and in visual mode (`TextObjectSpec.bare`), and a command in normal
 * mode that selects the match.
 * - After an operator the match is the target, so `.` repeats it on the next
 *   match: `cgnX<Esc>..`.
 * - In visual mode `gn` looks from past the head, so `gngn` takes the next
 *   match too. Not Vim's: after visual `gN` the head is the selection's end,
 *   not the match's start (a text object's range sets the anchor at its start),
 *   so `gNgN` does not go on to the match before.
 * - An empty match is no target: the command fails.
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
import { charRange, lastCovered } from "../targets";

/** The match under `from` is the first. `undefined` with the error given. */
export function matchAt(
  ctx: CommandContext,
  from: Pos,
  count: number,
  backwards: boolean,
): Range | undefined {
  const wanted = patternOf(ctx);
  if (wanted.kind === "refused") {
    ctx.error(wanted.refusal);
    return undefined;
  }
  const last = wanted.value;
  const search = casedFor(ctx, last);
  const wrap = ctx.option(wrapscan);
  const notFound = () => {
    ctx.error(vimError.notFound(patternShown(last)));
    return undefined;
  };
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
      const from =
        isVisual(ctx.mode) && !backwards
          ? moveChars(ctx.buffer, cursor.head, 1)
          : cursor.head;
      const match = matchAt(ctx, from, count, backwards);
      if (match === undefined) return undefined;
      const matchStart = rangeStart(match);
      const matchEnd = rangeEnd(match);
      if (!isVisual(ctx.mode)) return charRange(matchStart, matchEnd);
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
          head: lastCovered(ctx.buffer, rangeStart(match), rangeEnd(match)),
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
