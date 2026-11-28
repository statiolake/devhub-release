/**
 * `J` and `gJ` (`:help J`, `:help gJ`): join `count` lines (at least 2) into
 * the cursor's line.
 *
 * - `J` removes the leading blanks of each joined line and puts one space
 *   between the two texts, but none when the joined line is empty or starts
 *   with `)`, when the text before ends in a tab, or ends in a space (it is
 *   kept as the separator). With 'joinspaces' a `.` `!` or `?` before the
 *   separator gets a second space.
 * - `gJ` joins as the lines are.
 *
 * The cursor goes to where the last line was joined. A count past the end of
 * the buffer joins what is there, but only a count over 2: `J` on the last
 * line fails, as does `2J`. With N cursors, each joins its own lines; lines
 * that would be joined by two cursors are joined once (the cursors then
 * meet). The command fails when it joined nothing at any cursor. Visual `J`
 * (V3's, `actions/visualMisc.ts`) joins the lines of its selection through
 * `joinLines`.
 */

import type { ChangeContext, EditRef } from "../context";
import { joinspaces } from "../options/o4";
import { defineAction } from "../registry";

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
  const spaceAfterStop = ctx.option(joinspaces);
  for (const { first, last, cursors } of joins) {
    let joined = ctx.buffer.getLineContent(first);
    let atEnd: EditRef | undefined;
    for (let line = first; line < last; line++) {
      const lineEnd = ctx.buffer.getLineMaxColumn(line);
      const next = ctx.buffer.getLineContent(line + 1);
      const indent = spaces ? (/^[ \t]*/u.exec(next)?.[0].length ?? 0) : 0;
      const rest = next.slice(indent);
      let separator = "";
      if (
        spaces &&
        rest !== "" &&
        !rest.startsWith(")") &&
        joined !== "" &&
        !joined.endsWith("\t")
      ) {
        let before = joined[joined.length - 1];
        if (before === " ") before = joined[joined.length - 2] ?? "";
        else separator = " ";
        if (spaceAfterStop && /[.!?]/u.test(before)) separator += " ";
      }
      atEnd = ctx.edit(
        {
          startLineNumber: line,
          startColumn: lineEnd,
          endLineNumber: line + 1,
          endColumn: indent + 1,
        },
        separator,
      );
      joined += separator + rest;
    }
    const edit = atEnd as EditRef;
    for (const cursor of cursors) {
      ctx.placeCursor(cursor, (after) => {
        const at = after.rangeOf(edit);
        return { lineNumber: at.startLineNumber, column: at.startColumn };
      });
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
  keys: ["J"],
  repeatable: true,
  run(ctx, count) {
    joinLines(ctx, ofCursors(ctx, count), true);
  },
});

export const joinRaw = defineAction({
  id: "joinRaw",
  keys: ["gJ"],
  repeatable: true,
  run(ctx, count) {
    joinLines(ctx, ofCursors(ctx, count), false);
  },
});
