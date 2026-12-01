/**
 * `*` `#` `g*` `g#` and `gd` `gD` (`:help star`, `:help gd`): search for the
 * word under the cursor.
 *
 * - The word is the keyword under or after the primary cursor (one script:
 *   漢字 of 漢字かな), else the run of non-blanks; none is `E348`. With N
 *   cursors the pattern is the **primary's** word, and each cursor goes to
 *   its own next match (`editor.md` "Multiple cursors"); a cursor on that
 *   word searches from its start, as Vim does.
 * - `*` `#` match a whole word, as `\<word\>` does: the word does not
 *   continue on either side in its own character class, so it ends where
 *   the script changes. `g*` `g#` do not. The case is 'ignorecase''s alone
 *   (no 'smartcase'). The pattern becomes the last search, for `n` `N`.
 * - In visual mode `*` `#` search for the selected text instead
 *   (`actions/visualMisc.ts`, Neovim's v_star); `g*` `g#` stay this word's.
 * - `gD` goes to the first match in the file, `gd` to the first from the
 *   start of the current function (`[[`, or the empty line above it).
 * - With a language server providing the declaration (`gD`) or the
 *   definition (`gd`) for the buffer, in normal mode and after no operator,
 *   they ask it instead: a deferred jump to the first answer, a server's
 *   error the motion's error (no fallback to the search). After an operator
 *   or in visual mode they search text still (`dgd`).
 */

import type { CommandContext, MotionContext, MotionResult } from "../context";
import { firstLocation } from "../locations";
import { ignorecase, wrapscan } from "../options/s1";
import { defineMotion } from "../registry";
import { findMatch, lastSearch, pushHistory, searchHistory } from "../search";
import {
  charClassAt,
  isBlank,
  isKeywordClass,
  ScriptClass,
  graphemes,
} from "../text";
import type { Pos } from "../types";

interface Word {
  readonly text: string;
  /** 0-based UTF-16 offset in its line. */
  readonly start: number;
  readonly line: number;
}

/** The keyword under or after `offset` (else the run of non-blanks) on the line, or `undefined`. */
function wordAt(text: string, offset: number, line: number): Word | undefined {
  let k = offset;
  while (k < text.length && !isKeywordClass(charClassAt(text, k, false))) k++;
  if (k < text.length) {
    const cls = charClassAt(text, k, false);
    let s = k;
    let e = k;
    while (s > 0 && charClassAt(text, s - 1, false) === cls) s--;
    while (e < text.length && charClassAt(text, e, false) === cls) e++;
    return { text: text.slice(s, e), start: s, line };
  }
  let c = offset;
  while (c < text.length && isBlank(text[c])) c++;
  if (c >= text.length) return undefined;
  let s = c;
  let e = c;
  while (s > 0 && !isBlank(text[s - 1])) s--;
  while (e < text.length && !isBlank(text[e])) e++;
  return { text: text.slice(s, e), start: s, line };
}

function wordUnder(ctx: MotionContext, head: Pos): Word | undefined {
  return wordAt(
    ctx.buffer.getLineContent(head.lineNumber),
    head.column - 1,
    head.lineNumber,
  );
}

const CJK =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}\\u3006\\u30fc\\uff70\\uff9e\\uff9f\\uff10-\\uff19\\uff21-\\uff3a\\uff41-\\uff5a";

/** A regular expression matching one character of a `charClassAt` class. */
function classSource(cls: number): string {
  switch (cls) {
    case ScriptClass.Hiragana:
      return "\\p{Script=Hiragana}";
    case ScriptClass.Katakana:
      return "[\\p{Script=Katakana}\\u30fc\\uff70\\uff9e\\uff9f]";
    case ScriptClass.Kanji:
      return "[\\p{Script=Han}\\u3006]";
    case ScriptClass.FullwidthAlnum:
      return "[\\uff10-\\uff19\\uff21-\\uff3a\\uff41-\\uff5a]";
    case ScriptClass.Hangul:
      return "\\p{Script=Hangul}";
    default:
      return `(?:(?![${CJK}])[\\p{L}\\p{N}_])`;
  }
}

export function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/gu, "\\$&");
}

/** The pattern for `word`; `whole` is `\<word\>` (only a keyword has one). */
function patternOf(word: string, whole: boolean): string {
  const escaped = escapeRegExp(word);
  if (!whole) return escaped;
  const units = graphemes(word);
  const first = charClassAt(word, 0, false);
  const last = charClassAt(word, units[units.length - 1].index, false);
  return `(?<!${classSource(first)})${escaped}(?!${classSource(last)})`;
}

/** The start of the word at `head`, if it is the word searched for; else `head`. */
function startFor(ctx: MotionContext, head: Pos, word: Word): Pos {
  const here = wordUnder(ctx, head);
  return here !== undefined && here.text === word.text
    ? { lineNumber: head.lineNumber, column: here.start + 1 }
    : head;
}

/**
 * The `count`th match of `pattern` from `from`, as `n` finds it ('wrapscan',
 * 'ignorecase'; the messages of a wrap or a miss); `undefined` (with the
 * error) when there is none.
 */
export function searchCount(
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
      pattern,
      !ctx.option(ignorecase),
      at,
      backwards,
      wrap,
    );
    if (found === undefined) {
      if (wrap) ctx.error(`E486: Pattern not found: ${pattern}`);
      else
        ctx.message(
          backwards
            ? `E384: Search hit TOP without match for: ${pattern}`
            : `E385: Search hit BOTTOM without match for: ${pattern}`,
        );
      return undefined;
    }
    if (found.wrapped) {
      ctx.message(
        backwards
          ? "search hit TOP, continuing at BOTTOM"
          : "search hit BOTTOM, continuing at TOP",
      );
    }
    at = found.match.start;
  }
  return at;
}

function defineWordSearch(
  id: string,
  keys: string,
  backwards: boolean,
  whole: boolean,
  modes?: readonly ("normal" | "operatorPending")[],
) {
  return defineMotion({
    id,
    keys: [keys],
    ...(modes ? { modes } : {}),
    type: "exclusive",
    jump: true,
    numbered: true,
    run(ctx, cursor, count): MotionResult | undefined {
      const word = wordUnder(
        ctx,
        ctx.cursors.cursors[ctx.cursors.primary].head,
      );
      if (word === undefined) {
        ctx.error("E348: No string under cursor");
        return undefined;
      }
      const pattern = patternOf(
        word.text,
        whole && isKeywordClass(charClassAt(word.text, 0, false)),
      );
      ctx.set(searchHistory, pushHistory(ctx.get(searchHistory), pattern));
      ctx.set(lastSearch, {
        pattern,
        backwards,
        offset: undefined,
        noSmartcase: true,
      });
      const at = searchCount(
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
  ["normal", "operatorPending"],
);
export const searchWordBackward = defineWordSearch(
  "searchWordBackward",
  "#",
  true,
  true,
  ["normal", "operatorPending"],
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

function defineDeclaration(id: string, keys: string, local: boolean) {
  return defineMotion({
    id,
    keys: [keys],
    type: "exclusive",
    jump: true,
    run(ctx, cursor): MotionResult | undefined {
      // With a server that answers: a deferred jump (not after an operator
      // or in visual mode, where the text search is the answer, as `dgd`).
      const feature = local ? "definition" : "declaration";
      if (
        ctx.operator === undefined &&
        ctx.mode === "normal" &&
        ctx.features.provides(feature)
      ) {
        const head = ctx.cursors.cursors[ctx.cursors.primary].head;
        return {
          pos: cursor.head,
          type: "exclusive",
          defer: firstLocation(
            ctx.features.request(feature, { pos: head }),
            `no ${feature} found`,
          ),
        };
      }
      const word = wordUnder(
        ctx,
        ctx.cursors.cursors[ctx.cursors.primary].head,
      );
      if (
        word === undefined ||
        !isKeywordClass(charClassAt(word.text, 0, false))
      ) {
        ctx.error("E349: No identifier under cursor");
        return undefined;
      }
      const pattern = patternOf(word.text, true);
      ctx.set(searchHistory, pushHistory(ctx.get(searchHistory), pattern));
      ctx.set(lastSearch, {
        pattern,
        backwards: false,
        offset: undefined,
        noSmartcase: true,
      });
      const regex = new RegExp(pattern, ctx.option(ignorecase) ? "iu" : "u");
      const last = cursor.head.lineNumber;
      for (let l = declarationStart(ctx, last, local); l <= last; l++) {
        const m = regex.exec(ctx.buffer.getLineContent(l));
        if (m)
          return {
            pos: { lineNumber: l, column: m.index + 1 },
            type: "exclusive",
          };
      }
      ctx.error(`E486: Pattern not found: ${pattern}`);
      return undefined;
    },
  });
}

export const localDeclaration = defineDeclaration(
  "localDeclaration",
  "gd",
  true,
);
export const globalDeclaration = defineDeclaration(
  "globalDeclaration",
  "gD",
  false,
);
