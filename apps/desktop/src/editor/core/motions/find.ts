/**
 * Finding a character in the line (`:help f`, `t`, `F`, `T`, `;`, `,`). The
 * character is the command's argument: a key, or an IME commit (its text).
 * Matching is by grapheme, so a combining sequence is one character and a
 * match never starts or ends inside one. A failing find (no such character,
 * or fewer than `count` of them) fails the command.
 */

import { graphemeAtColumn } from "../text";
import { graphemes } from "../../../model/graphemes";
import type { MotionContext, MotionResult } from "../context";
import { defineMotion, defineState } from "../registry";

import type { Cursor, Pos } from "../types";
import { charwise } from "../types";

interface Find {
  /** The character searched for (a grapheme, or an IME commit's text). */
  readonly char: string;
  readonly forward: boolean;
  /** `t` / `T`: stop before the character. */
  readonly till: boolean;
}

/** The last `f` `F` `t` `T`, which `;` and `,` repeat. */
export const lastFind = defineState<Find | undefined>({
  id: "find.last",
  scope: "engine",
  init: () => undefined,
});

/** `f` and `t` include the character they stop on; `F` and `T` do not (`:help exclusive`). */
function result(pos: Pos, forward: boolean): MotionResult {
  return { pos, type: charwise(forward) };
}

/**
 * Where `find` takes `cursor`, `count` matches on; `undefined` where there
 * are not that many. `repeat` is `;` / `,`: a `t` that would not move
 * (the character is next to the cursor) goes on to the next match, as
 * Vim's default 'cpoptions' (without `;`) does for a count of 1.
 */
function search(
  ctx: MotionContext,
  cursor: Cursor,
  count: number,
  find: Find,
  repeat: boolean,
): Pos | undefined {
  const { lineNumber, column } = cursor.head;
  const text = ctx.buffer.getLineContent(lineNumber);
  const units = graphemes(text);
  const here = graphemeAtColumn(units, column);
  if (here === units.length) return undefined;
  const at = units[here].index === column - 1 ? here : here - 1;
  const { char, forward, till } = find;

  const matches: number[] = [];
  for (let i = 0; i < units.length; i++) {
    const start = units[i].index;
    if (!text.startsWith(char, start)) continue;
    const end = start + char.length;
    // the match must end where a grapheme ends
    if (end < text.length && !units.some((g) => g.index === end)) continue;
    matches.push(i);
  }
  const candidates = forward
    ? matches.filter((i) => i > at)
    : matches.filter((i) => i < at).reverse();

  let skip = 0;
  if (repeat && till && count === 1 && candidates.length > 0) {
    // `;` after `t` does not stay where it is
    if (candidates[0] === at + (forward ? 1 : -1)) skip = 1;
  }
  const target = candidates[skip + count - 1];
  if (target === undefined) return undefined;
  const landed = till ? target + (forward ? -1 : 1) : target;
  return { lineNumber, column: units[landed].index + 1 };
}

function typed(ctx: MotionContext): string | undefined {
  const char = ctx.chars[0];
  return char === undefined || char === "" ? undefined : char;
}

function defineFind(id: string, key: string, forward: boolean, till: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: charwise(forward),
    chars: 1,
    run(ctx, cursor, count): MotionResult | undefined {
      const char = typed(ctx);
      if (char === undefined) return undefined;
      const find = { char, forward, till };
      ctx.set(lastFind, find);
      const pos = search(ctx, cursor, count, find, false);
      return pos && result(pos, forward);
    },
  });
}

export const findForward = defineFind("findForward", "f", true, false);
export const findBackward = defineFind("findBackward", "F", false, false);
export const tillForward = defineFind("tillForward", "t", true, true);
export const tillBackward = defineFind("tillBackward", "T", false, true);

function defineRepeat(id: string, key: string, reverse: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "inclusive",
    run(ctx, cursor, count): MotionResult | undefined {
      const last = ctx.get(lastFind);
      if (last === undefined) return undefined;
      const find = reverse ? { ...last, forward: !last.forward } : last;
      const pos = search(ctx, cursor, count, find, true);
      return pos && result(pos, find.forward);
    },
  });
}

export const repeatFind = defineRepeat("repeatFind", ";", false);
export const repeatFindReverse = defineRepeat("repeatFindReverse", ",", true);
