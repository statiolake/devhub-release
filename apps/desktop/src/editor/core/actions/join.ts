/**
 * `J` and `gJ` (`:help J`, `:help gJ`): join `count` lines (at least 2) into
 * the cursor's line.
 *
 * - `J` removes the leading blanks of each joined line and puts one space
 *   between the two texts, but none when the joined line is empty or starts
 *   with `)`, when the text before ends in a tab, or ends in a space (it is
 *   kept as the separator), or where a multibyte character meets as
 *   `editor.join_space_at_multibyte` says. With `editor.join_spaces` a `.`
 *   `!` or `?` before the separator gets a second space.
 * - `gJ` joins as the lines are.
 * - With `editor.join_removes_comment_leader`, a joined line's comment
 *   leader goes when the line above ends in a comment (`J` takes its blanks
 *   too). The rules are `textFormat.ts` `joinStep`, `:join`'s too.
 *
 * The cursor goes to where the last line was joined. A count past the end of
 * the buffer joins what is there, but only a count over 2: `J` on the last
 * line fails, as does `2J`. With N cursors, each joins its own lines; lines
 * that would be joined by two cursors are joined once (the cursors then
 * meet). The command fails when it joined nothing at any cursor. Visual `J`
 * (`actions/visualMisc.ts`) joins the lines of its selection through
 * `joinLines`.
 */

import type { ChangeContext, EditRef } from "../context";
import { formatSettings } from "../options/formatoptions";
import { defineAction } from "../registry";
import { joinRules, joinStep } from "../textFormat";
import { toStartOf } from "../change";

interface Join {
  readonly first: number;
  readonly last: number;
  /** The cursors (indexes) that joined these lines. */
  readonly cursors: number[];
}

/** Lines to join from `line`: `count` of them (at least 2), for the cursor `cursor`. */
export interface JoinRequest {
  readonly cursor: number;
  readonly line: number;
  readonly count: number;
  /** A count past the buffer's end joins what is there, rather than failing. */
  readonly clamp: boolean;
}

/** The lines each request joins, spans that touch merged; none where `count` is too big. */
function spans(ctx: ChangeContext, requests: readonly JoinRequest[]): Join[] {
  const lines = ctx.buffer.getLineCount();
  const joins: Join[] = [];
  const order = [...requests].sort(
    (a, b) => a.line - b.line || a.cursor - b.cursor,
  );
  for (const { line, cursor, count, clamp } of order) {
    const join = Math.max(2, count);
    let last = line + join - 1;
    if (last > lines) {
      if (clamp) last = lines;
      else continue;
    }
    if (last <= line) continue;
    const previous = joins[joins.length - 1];
    if (previous && line <= previous.last) {
      joins[joins.length - 1] = {
        first: previous.first,
        last: Math.max(previous.last, last),
        cursors: [...previous.cursors, cursor],
      };
    } else joins.push({ first: line, last, cursors: [cursor] });
  }
  return joins;
}

/** Lines `first`..`last` joined as `rules` say (`:join`'s too): the edit at the last join. */
export function joinRun(
  ctx: Pick<ChangeContext, "buffer" | "edit">,
  first: number,
  last: number,
  rules: ReturnType<typeof joinRules>,
): EditRef | undefined {
  let joined = ctx.buffer.getLineContent(first);
  let atEnd: EditRef | undefined;
  for (let line = first; line < last; line++) {
    const next = ctx.buffer.getLineContent(line + 1);
    const { drop, separator } = joinStep(
      joined,
      ctx.buffer.getLineContent(line),
      next,
      rules,
    );
    atEnd = ctx.edit(
      {
        startLineNumber: line,
        startColumn: ctx.buffer.getLineMaxColumn(line),
        endLineNumber: line + 1,
        endColumn: drop + 1,
      },
      separator,
    );
    joined += separator + next.slice(drop);
  }
  return atEnd;
}

/**
 * Join as `J` (`spaces`) or `gJ` does, for each request; fails the command
 * when nothing was joined.
 */
export function joinLines(
  ctx: ChangeContext,
  requests: readonly JoinRequest[],
  spaces: boolean,
): void {
  const joins = spans(ctx, requests);
  if (joins.length === 0) {
    ctx.fail();
    return;
  }
  const rules = joinRules(formatSettings(ctx), spaces);
  for (const { first, last, cursors } of joins) {
    const edit = joinRun(ctx, first, last, rules) as EditRef;
    for (const cursor of cursors) {
      ctx.placeCursor(cursor, toStartOf(edit));
    }
  }
}

function ofCursors(ctx: ChangeContext, count: number): JoinRequest[] {
  return ctx.cursors.cursors.map((c, cursor) => ({
    cursor,
    line: c.head.lineNumber,
    count,
    clamp: ctx.count !== undefined && ctx.count > 2,
  }));
}

export const join = defineAction({
  id: "join",
  title: "行を連結",
  english: "Join Lines",
  keys: ["J"],
  repeatable: true,
  run(ctx, count) {
    joinLines(ctx, ofCursors(ctx, count), true);
  },
});

export const joinRaw = defineAction({
  id: "joinRaw",
  title: "空白を調整せずに行を連結",
  english: "Join Lines Without Spaces",
  keys: ["gJ"],
  repeatable: true,
  run(ctx, count) {
    joinLines(ctx, ofCursors(ctx, count), false);
  },
});
