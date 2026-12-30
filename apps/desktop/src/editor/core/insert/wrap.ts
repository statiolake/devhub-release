/**
 * What typing does with the comment leader and the text width (`:help
 * fo-table`, `docs/editor.md` "Formatting and joining"), by the rules of
 * `textFormat.ts`. Both run inside the key's own command, so `.` (which types
 * the insert again through the same entries) does them again, and undo takes
 * them with the insert.
 */

import { graphemes } from "../../../model/graphemes";
import { wholeLines } from "../lineSpans";
import { toEndOf } from "../change";
import { type Cursor, range } from "../types";
import type { InsertContext, Placement, Pos } from "../context";
import { formatSettings } from "../options/formatoptions";
import { defineHook, defineInsertAction, defineState } from "../registry";
import { cellsOf, isBlank } from "../text";
import {
  continuationPrefix,
  leaderAt,
  wrapLine,
  tokenEnd,
} from "../textFormat";
import { COMMIT_KEY } from "../keys";

// ---- where the insert started ------------------------------------------------------

/**
 * For `editor.auto_wrap_long_lines`: the line each cursor's insert started on,
 * taken when the insert types its first character, with its width as the line
 * was before it.
 */
export const insertStart = defineState<
  readonly { readonly lineNumber: number; readonly cells: number }[] | undefined
>({
  id: "insert.wrapStart",
  scope: "buffer",
  init: () => undefined,
});

/** A new insert's start is taken at its first character (`autoWrap`). */
export const insertStartMode = defineHook({
  id: "insert.wrapStartMode",
  on: "mode",
  run(ctx) {
    ctx.set(insertStart, undefined);
  },
});

// ---- auto-wrap -----------------------------------------------------------------------

export function autoWrap(ctx: InsertContext, typed: string): void {
  const settings = formatSettings(ctx);
  const width = settings.textWidth;
  if (width === 0 || (!settings.wrapText && !settings.wrapComments)) return;
  let starts = ctx.get(insertStart);
  if (starts === undefined) {
    const own = cellsOf(typed, settings.tabSize);
    starts = ctx.cursors.cursors.map(({ head }) => ({
      lineNumber: head.lineNumber,
      cells:
        cellsOf(ctx.buffer.getLineContent(head.lineNumber), settings.tabSize) -
        own,
    }));
    ctx.set(insertStart, starts);
  }
  if (graphemes(typed).every((g) => isBlank(g.text))) return;
  const live = ctx.insert.cursors();
  const done = new Set<number>();
  const placed = new Map<number, Placement>();
  live.cursors.forEach(({ head }, index) => {
    const { lineNumber } = head;
    if (done.has(lineNumber)) return;
    done.add(lineNumber);
    const start = starts?.[index];
    if (
      !settings.wrapLongLines &&
      start?.lineNumber === lineNumber &&
      start.cells > width
    )
      return;
    const line = ctx.buffer.getLineContent(lineNumber);
    const leader = settings.wrapComments
      ? leaderAt(line, settings.tokens)
      : undefined;
    if (!leader && !settings.wrapText) return;
    const prefix = continuationPrefix(line, leader, {
      ...settings,
      secondLineIndent: false,
    });
    const wrapped = wrapLine(line, head.column - 1, {
      width,
      tabSize: settings.tabSize,
      breaks: settings.breaks,
      leaderEnd: leader?.end ?? 0,
      prefix,
      prefixIsLeader: leader !== undefined,
      keepTrailingBlank: settings.trailingBlank,
    });
    if (wrapped.lines.length === 1) return;
    const ref = ctx.edit(
      wholeLines(ctx.buffer, { start: lineNumber, end: lineNumber }),
      wrapped.lines.join("\n"),
    );
    placed.set(index, (after) => ({
      lineNumber: after.rangeOf(ref).endLineNumber,
      column: wrapped.cursor + 1,
    }));
  });
  placeLive(ctx, live.cursors, live.primary, placed);
}

/**
 * The cursors `placed` where they say, the others where Monaco had them, moved
 * by the edits.
 */
function placeLive(
  ctx: InsertContext,
  cursors: readonly Pick<Cursor, "head">[],
  primary: number,
  placed: ReadonlyMap<number, Placement>,
): void {
  if (placed.size === 0) return;
  ctx.placeCursors(
    cursors.map(
      ({ head }, index) => placed.get(index) ?? ((after) => after.map(head)),
    ),
    primary,
  );
}

/** Monaco has typed it. */
export const insertCommit = defineInsertAction({
  id: "insertCommit",
  keys: [COMMIT_KEY],
  modes: ["insert"],
  run(ctx) {
    autoWrap(ctx, ctx.chars[0]);
  },
});

// ---- the comment leader on a new line ------------------------------------------------

/**
 * The token and its blanks, as written, of each cursor's line when the cursor
 * is past its token, else none.
 */
export function leadersAt(
  ctx: InsertContext,
  places: readonly Pos[],
): (string | undefined)[] {
  const { tokens } = formatSettings(ctx);
  return places.map(({ lineNumber, column }) => {
    const line = ctx.buffer.getLineContent(lineNumber);
    const leader = leaderAt(line, tokens);
    if (!leader || column - 1 < tokenEnd(leader)) return undefined;
    return line.slice(leader.start, leader.end);
  });
}

export function newlineWithLeaders(ctx: InsertContext, leaders: boolean): void {
  const each = leaders
    ? leadersAt(
        ctx,
        ctx.insert.cursors().cursors.map((c) => c.head),
      )
    : [];
  ctx.insert.newline();
  const live = ctx.insert.cursors();
  const placed = new Map<number, Placement>();
  live.cursors.forEach(({ head }, index) => {
    const leader = each[index];
    if (leader === undefined) return;
    const ref = ctx.edit(range(head, head), leader);
    placed.set(index, toEndOf(ref));
  });
  placeLive(ctx, live.cursors, live.primary, placed);
}
