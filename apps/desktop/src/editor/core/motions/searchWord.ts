/**
 * `*` `#` `g*` `g#` and `gd` `gD` (`:help star`, `:help gd`): search for the
 * word under the cursor.
 *
 * - The word is the keyword under or after the primary cursor (one script:
 *   漢字 of 漢字かな), else what is there up to the next blank; none is `E348`. With N
 *   cursors the pattern is the **primary's** word, and each cursor goes to
 *   its own next match (`editor.md` "Multiple cursors"); a cursor on that
 *   word searches from its start, as Vim does.
 * - `*` `#` match a whole word, as `\<word\>` does: the word does not
 *   continue on either side in its own character class, so it ends where
 *   the script changes. `g*` `g#` do not. The case is `editor.ignore_case`'s alone
 *   (no `editor.smart_case`). The pattern becomes the last search, for `n` `N`.
 * - In visual mode `*` `#` search for the selected text instead
 *   (`actions/visualMisc.ts`, Neovim's v_star); `g*` `g#` stay this word's.
 * - `gD` goes to the first match in the file, `gd` to the first from the
 *   start of the current function (`[[`, or the empty line above it), comment
 *   lines left out; they fail where no line above the cursor's has one.
 * - They search text with a language server too, as Neovim's do: its
 *   `CTRL-]` (`tagfunc`) is the server's definition, and the declaration is
 *   the `declarationJump` action (`actions/definition.ts`).
 */

import { primaryOf, rangeStart } from "../types";
import { vimError } from "../../../model/vimErrors";
import type { CommandContext, MotionContext, MotionResult } from "../context";
import { wrapscan } from "../options/search";
import { defineMotion } from "../registry";
import {
  compiled,
  findMatch,
  casedFor,
  sayMissed,
  searchForText,
} from "../search";
import { keywordAt, wordPattern } from "../text";
import { formatSettings } from "../options/formatoptions";
import { leaderAt } from "../textFormat";
import type { Pos } from "../types";

type Word = NonNullable<ReturnType<typeof keywordAt>>;

function wordUnder(ctx: MotionContext, head: Pos): Word | undefined {
  return keywordAt(ctx.buffer.getLineContent(head.lineNumber), head.column - 1);
}

/** The start of the word at `head`, if it is the word searched for; else `head`. */
function startFor(ctx: MotionContext, head: Pos, word: Word): Pos {
  const here = wordUnder(ctx, head);
  return here !== undefined && here.text === word.text
    ? { lineNumber: head.lineNumber, column: here.start + 1 }
    : head;
}

/**
 * The `count`th match of `pattern` from `from`, as `n` finds it (`editor.wrap_scan`,
 * `editor.ignore_case`; the message of a miss); `undefined` (with the
 * error) when there is none.
 */
export function nthMatch(
  ctx: CommandContext,
  pattern: string,
  backwards: boolean,
  from: Pos,
  count: number,
): Pos | undefined {
  const wrap = ctx.option(wrapscan);
  let at = from;
  for (let i = 0; i < count; i++) {
    const found = findMatch(
      ctx.buffer,
      casedFor(ctx, { pattern, noSmartcase: true }),
      at,
      backwards,
      wrap,
    );
    if (found === undefined) {
      sayMissed(ctx, { pattern }, backwards);
      return undefined;
    }
    // Going round says nothing: the status bar's count (`3/17`) says
    // where the match is (`actions/highlight.ts`, `activeSearchCount`).
    at = rangeStart(found.match);
  }
  return at;
}

function defineWordSearch(
  id: string,
  keys: string,
  backwards: boolean,
  whole: boolean,
  modes?: readonly ("normal" | "operator")[],
) {
  return defineMotion({
    id,
    keys: [keys],
    ...(modes ? { modes } : {}),
    type: "exclusive",
    jump: true,
    numbered: true,
    run(ctx, cursor, count): MotionResult | undefined {
      const word = wordUnder(ctx, primaryOf(ctx.cursors).head);
      if (word === undefined) {
        ctx.error(vimError.noStringUnderCursor);
        return undefined;
      }
      const pattern = wordPattern(word.text, whole && word.keyword);
      searchForText(ctx, pattern, backwards);
      const at = nthMatch(
        ctx,
        pattern,
        backwards,
        startFor(ctx, cursor.head, word),
        count,
      );
      if (at === undefined) return undefined;
      return { pos: at, type: "exclusive" };
    },
  });
}

export const searchWordForward = defineWordSearch(
  "searchWordForward",
  "*",
  false,
  true,
  ["normal", "operator"],
);
export const searchWordBackward = defineWordSearch(
  "searchWordBackward",
  "#",
  true,
  true,
  ["normal", "operator"],
);
export const searchWordForwardPartial = defineWordSearch(
  "searchWordForwardPartial",
  "g*",
  false,
  false,
);
export const searchWordBackwardPartial = defineWordSearch(
  "searchWordBackwardPartial",
  "g#",
  true,
  false,
);

/** The first line `gd` looks from: the function's start (`[[`, else the empty line above it), or line 1 for `gD`. */
function declarationStart(
  ctx: MotionContext,
  line: number,
  local: boolean,
): number {
  if (!local) return 1;
  let l = line;
  while (l > 1 && !ctx.buffer.getLineContent(l).startsWith("{")) l--;
  while (l > 1 && ctx.buffer.getLineContent(l - 1).length !== 0) l--;
  return l;
}

function defineDeclaration(
  id: string,
  keys: readonly string[],
  local: boolean,
) {
  return defineMotion({
    id,
    keys,
    type: "exclusive",
    jump: true,
    run(ctx, cursor): MotionResult | undefined {
      const word = wordUnder(ctx, primaryOf(ctx.cursors).head);
      if (word === undefined || !word.keyword) {
        ctx.error(vimError.noIdentifierUnderCursor);
        return undefined;
      }
      const pattern = wordPattern(word.text, true);
      searchForText(ctx, pattern, false);
      const regex = compiled(
        casedFor(ctx, { pattern, noSmartcase: true }),
        "first",
      );
      const { tokens } = formatSettings(ctx);
      const here = cursor.head.lineNumber;
      for (let l = declarationStart(ctx, here, local); l < here; l++) {
        const text = ctx.buffer.getLineContent(l);
        if (leaderAt(text, tokens) !== undefined) continue;
        const m = regex.exec(text);
        if (m)
          return {
            pos: { lineNumber: l, column: m.index + 1 },
            type: "exclusive",
          };
      }
      ctx.fail();
      return undefined;
    },
  });
}

export const localDeclaration = defineDeclaration("localDeclaration", [], true);
export const globalDeclaration = defineDeclaration(
  "globalDeclaration",
  ["gD"],
  false,
);
