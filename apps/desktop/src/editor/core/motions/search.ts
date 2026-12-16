/**
 * `/pattern<CR>`, `?pattern<CR>`, `n`, `N` (`:help search-commands`). The
 * pattern is the motion's command line (`ctx.line`, typed by F11's command
 * line, or `d/foo` after an operator); the match is found by `core/search.ts`
 * over the buffer, and the last pattern is its state for `n`, `N`, `//`.
 *
 * - Every cursor goes to its own next match (`editor.md` "Multiple cursors").
 * - Offsets (`/foo/e+1`, `/foo/s-1`, `/foo/+2`, `:help search-offset`): an
 *   `e` offset is inclusive, a line offset is linewise (to the first
 *   non-blank), `s` and `b` are exclusive. A match whose offset position is
 *   not past the cursor is skipped, so `n` after `/foo/e` or `/foo/s-1`
 *   does not stay on the same match.
 * - An empty pattern is the last one (`//e`); a line with nothing at all
 *   also keeps the last offset. No last pattern is `E35`.
 * - `editor.wrap_scan` on: a search that goes past the end continues at the start
 *   (nothing says so: the status bar counts where the match is); off: it
 *   stops there (`E385`, `E384`) and fails.
 *   A pattern with no match at all is `E486`; one that does not compile as
 *   a JavaScript regular expression is `E383`.
 */

import type { MotionContext, MotionResult } from "../context";
import { switchedOff } from "../actions/highlight";
import { ignorecase, smartcase, wrapscan } from "../options/s1";
import { defineMotion } from "../registry";
import {
  findMatch,
  lastSearch,
  moveChars,
  type LastSearch,
  type Match,
  parseOffset,
  searchMatchCase,
  regexError,
  searchHistory,
  splitSearchOffset,
} from "../search";
import { pushHistory } from "../../../model/lineHistory";
import { comparePos } from "../types";
import type { Cursor, Pos } from "../types";

/** The first non-blank of the line (past its end when it is all blank), as a position. */
function firstNonBlank(ctx: MotionContext, lineNumber: number): Pos {
  const text = ctx.buffer.getLineContent(lineNumber);
  const at = text.search(/[^ \t]/u);
  return { lineNumber, column: (at < 0 ? text.length : at) + 1 };
}

/** Where a match takes the cursor, with its offset. */
function landing(
  ctx: MotionContext,
  match: Match,
  offset: string | undefined,
): { pos: Pos; type: "exclusive" | "inclusive" | "linewise" } | string {
  if (offset === undefined || offset === "") {
    return { pos: match.start, type: "exclusive" };
  }
  const parsed = parseOffset(offset);
  if (parsed === undefined) return `E474: 引数が正しくありません: ${offset}`;
  if (parsed.kind === "line") {
    const last = ctx.buffer.getLineCount();
    const line = Math.min(Math.max(match.start.lineNumber + parsed.n, 1), last);
    return { pos: firstNonBlank(ctx, line), type: "linewise" };
  }
  if (parsed.kind === "start") {
    return {
      pos: moveChars(ctx.buffer, match.start, parsed.n),
      type: "exclusive",
    };
  }
  const empty = comparePos(match.start, match.end) === 0;
  const lastChar = empty ? match.start : moveChars(ctx.buffer, match.end, -1);
  return {
    pos: moveChars(ctx.buffer, lastChar, parsed.n),
    type: "inclusive",
  };
}

/** `search` made `count` times from `cursor`; `undefined` (with the message) where it fails. */
function searchFrom(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  search: LastSearch,
  backwards: boolean,
): MotionResult | undefined {
  const { pattern, offset } = search;
  const matchCase = searchMatchCase(
    search,
    ctx.option(ignorecase),
    ctx.option(smartcase),
  );
  const wrap = ctx.option(wrapscan);
  const from = cursor.head;
  let at = from;
  let result: MotionResult | undefined;
  let first: Match | undefined;
  for (let i = 0; i < count; i++) {
    let found = findMatch(ctx.buffer, pattern, matchCase, at, backwards, wrap);
    if (found === undefined) {
      if (wrap) ctx.error(`E486: 見つかりません: ${pattern}`);
      else
        ctx.message(
          backwards
            ? `E384: 先頭まで検索しましたが見つかりません: ${pattern}`
            : `E385: 末尾まで検索しましたが見つかりません: ${pattern}`,
        );
      return undefined;
    }
    let target = landing(ctx, found.match, offset);
    if (typeof target === "string") {
      ctx.error(target);
      return undefined;
    }
    if (i === 0) {
      // a match whose offset position is not past the cursor is the one the cursor is on
      first = found.match;
      while (
        !found.wrapped &&
        (backwards
          ? comparePos(target.pos, from) >= 0
          : comparePos(target.pos, from) <= 0)
      ) {
        const next = findMatch(
          ctx.buffer,
          pattern,
          matchCase,
          found.match.start,
          backwards,
          wrap,
        );
        if (next === undefined) break;
        if (comparePos(next.match.start, first.start) === 0) break;
        found = next;
        const again = landing(ctx, found.match, offset);
        if (typeof again === "string") {
          ctx.error(again);
          return undefined;
        }
        target = again;
      }
    }
    // Going round says nothing: the status bar's count (`3/17`) says
    // where the match is (`actions/highlight.ts`, `activeSearchCount`).
    at = found.match.start;
    result = { pos: target.pos, type: target.type };
  }
  return result;
}

function defineSearch(id: string, key: "/" | "?") {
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
      const pattern = typed.pattern === "" ? previous?.pattern : typed.pattern;
      ctx.set(searchHistory, pushHistory(ctx.get(searchHistory), text));
      if (pattern === undefined) {
        ctx.error("E35: 以前の検索パターンがありません");
        return undefined;
      }
      const invalid = regexError(pattern);
      if (invalid !== undefined) {
        ctx.error(
          `E383: 検索パターンが正しくありません: ${pattern} (${invalid})`,
        );
        return undefined;
      }
      // a line with nothing on it repeats the last offset too, `//` does not
      const offset = text === "" ? previous?.offset : typed.offset;
      const search = { pattern, backwards, offset };
      ctx.set(lastSearch, search);
      return searchFrom(ctx, cursor, count, search, backwards);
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
      const last = ctx.get(lastSearch);
      if (last === undefined) {
        ctx.error("E35: 以前の検索パターンがありません");
        return undefined;
      }
      // `n` after `:noh` draws the matches again (Vim's no_hlsearch).
      ctx.set(switchedOff, undefined);
      const invalid = regexError(last.pattern);
      if (invalid !== undefined) {
        ctx.error(
          `E383: 検索パターンが正しくありません: ${last.pattern} (${invalid})`,
        );
        return undefined;
      }
      return searchFrom(
        ctx,
        cursor,
        count,
        last,
        reverse ? !last.backwards : last.backwards,
      );
    },
  });
}

export const searchNext = defineRepeat("searchNext", "n", false);
export const searchPrevious = defineRepeat("searchPrevious", "N", true);
