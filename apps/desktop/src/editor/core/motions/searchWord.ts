/**
 * `*` `#` `g*` `g#` and `gd` `gD` (`:help star`, `:help gd`).
 * - The word is the keyword under or after the primary cursor (one script: 漢字
 *   of 漢字かな), else what is there up to the next blank. A cursor on that
 *   word searches from its start, as Vim does.
 * - `*` `#` match a whole word, as `\<word\>` does: the word does not continue
 *   on either side in its own character class (`ScriptClass`). In visual mode
 *   they are `actions/visualMisc.ts`'s (Neovim's v_star); `g*` `g#` stay these.
 * - `gD` goes to the first match in the file, `gd` to the first from the start
 *   of the current function (`[[`, or the empty line above it), comment lines
 *   left out; they fail where no line above the cursor's has one. They search
 *   text with a language server too, as Neovim's do: the server's declaration
 *   is the `declarationJump` action (`actions/definition.ts`).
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
import { keywordAt, wordPattern, isBlankLine } from "../text";
import { formatSettings } from "../options/formatoptions";
import { leaderAt } from "../textFormat";
import type { Pos } from "../types";
import { findParagraph } from "./block";

type Word = NonNullable<ReturnType<typeof keywordAt>>;

function wordUnder(ctx: MotionContext, head: Pos): Word | undefined {
  return keywordAt(ctx.buffer.getLineContent(head.lineNumber), head.column - 1);
}

/** The start of the word at `head`, if it is the one searched for; else `head`. */
function startFor(ctx: MotionContext, head: Pos, word: Word): Pos {
  const here = wordUnder(ctx, head);
  return here !== undefined && here.text === word.text
    ? { lineNumber: head.lineNumber, column: here.start + 1 }
    : head;
}

/** As `n` finds it; `undefined` (with the error) when there is none. */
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

function declarationStart(
  ctx: MotionContext,
  line: number,
  local: boolean,
): number {
  if (!local) return 1;
  let l = findParagraph(ctx, line, false, 1, "{", false)?.line ?? 1;
  while (l > 1 && !isBlankLine(ctx.buffer.getLineContent(l))) l--;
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
