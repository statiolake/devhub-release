/**
 * `/pattern<CR>`, `?pattern<CR>`, `n`, `N` (`:help search-commands`,
 * `docs/editor.md` "Search"); the match is found by `core/search.ts`.
 *
 * A match whose offset position (`:help search-offset`) is not past the cursor
 * is skipped, so `n` after `/foo/e` or `/foo/s-1` does not stay on the same
 * match.
 */

import { ok, refused, type Result } from "../../../model/result";
import { lineWithin } from "../buffer";
import type { SearchKind } from "../cmdline";
import { vimError, type EditorError } from "../../../model/vimErrors";
import type { MotionContext, MotionResult } from "../context";
import { switchedOff } from "../actions/highlight";
import { wrapscan } from "../options/search";
import { defineMotion } from "../registry";
import {
  checkedPattern,
  findMatch,
  matchBegunBy,
  lastSearch,
  sayMissed,
  moveChars,
  type LastSearch,
  parseOffset,
  casedFor,
  onMatch,
  noteSearch,
  splitSearchOffset,
  takePattern,
} from "../search";
import {
  comparePos,
  isEmptyRange,
  posEquals,
  rangeEnd,
  rangeStart,
} from "../types";
import type { Cursor, Range } from "../types";

function landing(
  ctx: MotionContext,
  match: Range,
  offset: string | undefined,
): Result<Required<Pick<MotionResult, "pos" | "type">>, EditorError> {
  if (offset === undefined || offset === "") {
    return ok({ pos: onMatch(ctx.buffer, match), type: "exclusive" });
  }
  const parsed = parseOffset(offset);
  if (parsed === undefined) return refused(vimError.argument(offset));
  if (parsed.kind === "line") {
    const line = lineWithin(ctx.buffer, match.startLineNumber + parsed.n);
    return ok({ pos: { lineNumber: line, column: 1 }, type: "linewise" });
  }
  if (parsed.kind === "start") {
    return ok({
      pos: moveChars(ctx.buffer, rangeStart(match), parsed.n),
      type: "exclusive",
    });
  }
  const lastChar = isEmptyRange(match)
    ? rangeStart(match)
    : moveChars(ctx.buffer, rangeEnd(match), -1);
  return ok({
    pos: moveChars(ctx.buffer, lastChar, parsed.n),
    type: "inclusive",
  });
}

/**
 * `undefined` (with the message) where it fails. `repeats`: it is the last
 * search again, which goes on past the match whose line offset led to the
 * cursor's line (`docs/editor.md` "Search"); a pattern typed takes the next
 * match wherever its line is.
 */
function searchFrom(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  search: LastSearch,
  backwards: boolean,
  repeats: boolean,
): MotionResult | undefined {
  const { offset } = search;
  const cased = casedFor(ctx, search);
  const wrap = ctx.option(wrapscan);
  const from = cursor.head;
  /** The match starting at the cursor or before it, when the offset lands past the cursor (`/foo/e` on `foo`). */
  const matchHere = (): Range | undefined => {
    if (offset === undefined) return undefined;
    const match = matchBegunBy(ctx.buffer, cased, from);
    if (match === undefined) return undefined;
    const to = landing(ctx, match, offset);
    return to.kind === "ok" &&
      to.value.type !== "linewise" &&
      comparePos(to.value.pos, from) > 0
      ? match
      : undefined;
  };
  let at = from;
  let result: MotionResult | undefined;
  let first: Range | undefined;
  const here = backwards ? undefined : matchHere();
  for (let i = 0; i < count; i++) {
    let found =
      i === 0 && here !== undefined
        ? { match: here, wrapped: false }
        : findMatch(ctx.buffer, cased, at, backwards, wrap);
    if (found === undefined) {
      sayMissed(ctx, search, backwards);
      return undefined;
    }
    const landed = landing(ctx, found.match, offset);
    if (landed.kind === "refused") {
      ctx.error(landed.refusal);
      return undefined;
    }
    let target = landed.value;
    if (i === 0) {
      // a match whose offset position is not past the cursor is the one the cursor is on
      first = found.match;
      while (
        !found.wrapped &&
        (repeats || target.type !== "linewise") &&
        (backwards
          ? comparePos(target.pos, from) >= 0
          : comparePos(target.pos, from) <= 0)
      ) {
        const next = findMatch(
          ctx.buffer,
          cased,
          rangeStart(found.match),
          backwards,
          wrap,
        );
        if (next === undefined) break;
        if (posEquals(rangeStart(next.match), rangeStart(first))) break;
        found = next;
        const again = landing(ctx, found.match, offset);
        if (again.kind === "refused") {
          ctx.error(again.refusal);
          return undefined;
        }
        target = again.value;
      }
    }
    at = rangeStart(found.match);
    result = { pos: target.pos, type: target.type };
  }
  return result;
}

function defineSearch(id: string, key: SearchKind) {
  const backwards = key === "?";
  return defineMotion({
    id,
    keys: [key],
    type: "exclusive",
    jump: true,
    numbered: true,
    line: key,
    run(ctx, cursor, count): MotionResult | undefined {
      const text = ctx.line;
      if (text === undefined) {
        throw new Error(`${id}: the command line was not given`);
      }
      const previous = ctx.get(lastSearch);
      const typed = splitSearchOffset(text, key);
      noteSearch(ctx, text);
      // A line with nothing on it repeats the last offset too; `//` does not.
      const offset = text === "" ? previous?.offset : typed.offset;
      const wanted = takePattern(ctx, typed.pattern, { backwards, offset });
      if (wanted.kind === "refused") {
        ctx.error(wanted.refusal);
        return undefined;
      }
      return searchFrom(
        ctx,
        cursor,
        count,
        { ...wanted.value, backwards, offset },
        backwards,
        text === "",
      );
    },
  });
}

export const searchForward = defineSearch("searchForward", "/");
export const searchBackward = defineSearch("searchBackward", "?");

function defineRepeat(id: string, key: "n" | "N", reverse: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "exclusive",
    jump: true,
    numbered: true,
    run(ctx, cursor, count): MotionResult | undefined {
      const checked = checkedPattern(ctx.get(lastSearch));
      if (checked.kind === "refused") {
        ctx.error(checked.refusal);
        return undefined;
      }
      const last = checked.value;
      ctx.set(switchedOff, undefined);
      return searchFrom(
        ctx,
        cursor,
        count,
        last,
        reverse ? !last.backwards : last.backwards,
        true,
      );
    },
  });
}

export const searchNext = defineRepeat("searchNext", "n", false);
export const searchPrevious = defineRepeat("searchPrevious", "N", true);
