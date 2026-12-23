/**
 * What typing does with the comment leader and the text width (`:help
 * fo-table`, `docs/editor.md` "Formatting and joining"), by the rules of
 * `textFormat.ts`:
 *
 * - **Auto-wrap** (`autoWrap`): a character (or an IME commit) typed past
 *   `editor.text_width` breaks the line, Neovim's `internal_format`: in a
 *   line comment with `editor.auto_wrap_comments` the new line starts with
 *   the leader, any other line with `editor.auto_wrap_text` takes the
 *   line's indent (with `editor.format_numbered_lists`, a list item's text
 *   column). A blank typed does not wrap, and with
 *   `editor.auto_wrap_long_lines` off the line the insert started on does
 *   not when it was too long already (`insertStart`).
 * - **The comment leader on a new line** (`leadersAt`, `continueLeaders`):
 *   `<CR>` with `editor.comment_leader_on_enter` and `o` `O` with
 *   `editor.comment_leader_on_open` start the new line with the leader of
 *   the line it came from.
 *
 * Both run inside the key's own command, so `.` (which types the insert
 * again through the same entries) does them again, and undo takes them with
 * the insert.
 */

import { range } from "../types";
import type { InsertContext, Placement, Pos } from "../context";
import { formatSettings } from "../options/formatoptions";
import { defineHook, defineInsertAction, defineState } from "../registry";
import { cellsOf, graphemes } from "../text";
import { continuationPrefix, leaderAt, wrapLine } from "../textFormat";

// ---- where the insert started ------------------------------------------------------

/**
 * The line each cursor's insert started on and its width then
 * (`editor.auto_wrap_long_lines`): taken when the insert types its first
 * character, as the line was before it.
 */
export const insertStart = defineState<
  readonly { readonly lineNumber: number; readonly cells: number }[] | undefined
>({
  id: "insert.wrapStart",
  scope: "buffer",
  init: () => undefined,
});

/** A new mode, a new insert: its start is taken at its first character (`autoWrap`). */
export const insertStartMode = defineHook({
  id: "insert.wrapStartMode",
  on: "mode",
  run(ctx) {
    ctx.set(insertStart, undefined);
  },
});

// ---- auto-wrap -----------------------------------------------------------------------

/** Break each cursor's line that `typed`, just typed, took past the text width. */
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
  if (graphemes(typed).every((g) => g.text === " " || g.text === "\t")) return;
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
      {
        startLineNumber: lineNumber,
        startColumn: 1,
        endLineNumber: lineNumber,
        endColumn: line.length + 1,
      },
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
 * The cursors after the engine's own edits in insert mode: those `placed`
 * where they say, the others where Monaco had them, moved by the edits.
 */
function placeLive(
  ctx: InsertContext,
  cursors: readonly { readonly head: Pos }[],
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

/** An IME commit in insert mode (Monaco has typed it): wrapped as a typed character is. */
export const insertCommit = defineInsertAction({
  id: "insertCommit",
  keys: ["<Commit>"],
  modes: ["insert"],
  run(ctx) {
    autoWrap(ctx, ctx.chars[0]);
  },
});

// ---- the comment leader on a new line ------------------------------------------------

/**
 * The leader (the token and its blanks, as written) each cursor's new line
 * would continue: of the cursor's line when the cursor is past its token,
 * else none.
 */
export function leadersAt(
  ctx: InsertContext,
  places: readonly Pos[],
): (string | undefined)[] {
  const { tokens } = formatSettings(ctx);
  return places.map(({ lineNumber, column }) => {
    const line = ctx.buffer.getLineContent(lineNumber);
    const leader = leaderAt(line, tokens);
    if (!leader || column - 1 < leader.start + leader.token.length)
      return undefined;
    return line.slice(leader.start, leader.end);
  });
}

/** The host's line break at every cursor; with `leaders`, a line comment's goes on on the new line. */
export function newlineWithLeaders(ctx: InsertContext, leaders: boolean): void {
  const each = leaders
    ? leadersAt(
        ctx,
        ctx.insert.cursors().cursors.map((c) => c.head),
      )
    : [];
  ctx.insert.newline();
  continueLeaders(ctx, each);
}

/** Type each cursor's leader (`leadersAt`, by cursor) where Monaco's cursor now is. */
function continueLeaders(
  ctx: InsertContext,
  leaders: readonly (string | undefined)[],
): void {
  const live = ctx.insert.cursors();
  const placed = new Map<number, Placement>();
  live.cursors.forEach(({ head }, index) => {
    const leader = leaders[index];
    if (leader === undefined) return;
    const ref = ctx.edit(range(head, head), leader);
    placed.set(index, (after) => {
      const end = after.rangeOf(ref);
      return { lineNumber: end.endLineNumber, column: end.endColumn };
    });
  });
  placeLive(ctx, live.cursors, live.primary, placed);
}
