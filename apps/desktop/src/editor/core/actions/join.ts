/**
 * `J` and `gJ` (`:help J`, `:help gJ`); what goes between two lines is
 * `joinStep`'s (`textFormat.ts`).
 *
 * A count past the end of the buffer joins what is there, but only a count over
 * 2: `J` on the last line fails, as does `2J`. Lines that two cursors would
 * join are joined once, and the cursors meet.
 */

import type { LineSpan } from "../lineSpans";
import type { ChangeContext, EditRef } from "../context";
import { formatSettings } from "../options/formatoptions";
import { defineAction } from "../registry";
import { joinRules, joinStep } from "../textFormat";
import { toStartOf } from "../change";
import { lineEnd } from "../buffer";
import { charRange } from "../targets";

interface Join extends LineSpan {
  /** The cursors (indexes) that joined these lines. */
  readonly cursors: number[];
}

export interface JoinRequest {
  readonly cursor: number;
  readonly line: number;
  readonly count: number;
  readonly clamp: boolean;
}

/** The lines each request joins, spans that touch merged. */
function spans(ctx: ChangeContext, requests: readonly JoinRequest[]): Join[] {
  const lines = ctx.buffer.getLineCount();
  const joins: Join[] = [];
  const order = [...requests].sort(
    (a, b) => a.line - b.line || a.cursor - b.cursor,
  );
  for (const { line, cursor, count, clamp } of order) {
    const join = Math.max(2, count);
    let end = line + join - 1;
    if (end > lines) {
      if (clamp) end = lines;
      else continue;
    }
    if (end <= line) continue;
    const previous = joins[joins.length - 1];
    if (previous && line <= previous.end) {
      joins[joins.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, end),
        cursors: [...previous.cursors, cursor],
      };
    } else joins.push({ start: line, end, cursors: [cursor] });
  }
  return joins;
}

/**
 * Each of `runs` joined into one line as `J` (`spaces`) or `gJ` does: the edit
 * at the last join of each.
 */
export function joinRuns(
  ctx: ChangeContext,
  runs: readonly LineSpan[],
  spaces: boolean,
): EditRef[] {
  const rules = joinRules(formatSettings(ctx), spaces);
  const edits = runs.map((run) => joinRun(ctx, run, rules));
  ctx.markChanged((after) =>
    edits.map(({ start }) => {
      const at = toStartOf(start)(after);
      return charRange(at, lineEnd(after.buffer, at.lineNumber));
    }),
  );
  return edits.map(({ end }) => end);
}

/** The edits at the first join and the last. */
function joinRun(
  ctx: Pick<ChangeContext, "buffer" | "edit">,
  run: LineSpan,
  rules: ReturnType<typeof joinRules>,
): { readonly start: EditRef; readonly end: EditRef } {
  let joined = ctx.buffer.getLineContent(run.start);
  const edits: EditRef[] = [];
  for (let line = run.start; line < run.end; line++) {
    const next = ctx.buffer.getLineContent(line + 1);
    const { drop, separator } = joinStep(
      joined,
      ctx.buffer.getLineContent(line),
      next,
      rules,
    );
    edits.push(
      ctx.edit(
        {
          startLineNumber: line,
          startColumn: ctx.buffer.getLineMaxColumn(line),
          endLineNumber: line + 1,
          endColumn: drop + 1,
        },
        separator,
      ),
    );
    joined += separator + next.slice(drop);
  }
  return { start: edits[0], end: edits[edits.length - 1] };
}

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
  joinRuns(ctx, joins, spaces).forEach((edit, i) => {
    for (const cursor of joins[i].cursors)
      ctx.placeCursor(cursor, toStartOf(edit));
  });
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
