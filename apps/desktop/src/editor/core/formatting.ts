/**
 * Formatting by a language server (`docs/language-servers.md`, "Async
 * results"): what `=`, `gq` (`operators/shift.ts`, `operators/format.ts`) and
 * `:lsp format` share. A command asks `rangeFormatting` once per run of
 * lines (overlapping and adjacent ones are one) with the buffer's own
 * indent options, waits for every answer (`allPending`), and makes the
 * edits of all of them in its own undo step.
 */

import { wholeLines } from "./lineSpans";
import type { LineSpan } from "./lineSpans";
import type { ChangeContext, CommandContext, ExContext } from "./context";
import type { TextEdit, Range } from "./types";
import { allPending, DEADLINE_MS } from "./pending";
import { fromDocument } from "./buffer";
import { expandtab, shiftwidth } from "./options/indent";

/** What a formatter is told of the indentation (Neovim's `make_formatting_params`). */
export function formatOptions(ctx: CommandContext): {
  readonly tabSize: number;
  readonly insertSpaces: boolean;
} {
  return {
    tabSize: ctx.option(shiftwidth),
    insertSpaces: ctx.option(expandtab),
  };
}

const before = (a: Range, b: Range) =>
  a.endLineNumber < b.startLineNumber ||
  (a.endLineNumber === b.startLineNumber && a.endColumn <= b.startColumn);

/**
 * Format `spans` (distinct runs of lines) with the buffer's servers' range
 * formatter, then `done` runs with the edits made. Edits that overlap (two
 * answers touching the same text) fail the command, nothing changed.
 */
export function formatSpans(
  ctx: ChangeContext,
  spans: readonly LineSpan[],
  done: (after: ExContext) => void,
): void {
  const options = formatOptions(ctx);
  const pending = allPending(
    spans.map((span) =>
      ctx.features.request("rangeFormatting", {
        range: wholeLines(ctx.buffer, span.start, span.end),
        ...options,
      }),
    ),
  );
  ctx.awaitResult(
    pending,
    (after, answers) => {
      if (!applyFormatting(after, answers.flat())) return;
      done(after);
    },
    { deadlineMs: DEADLINE_MS.long },
  );
}

/**
 * Make `edits` through `ctx`; false (and an error) when two overlap. They
 * are the server's, made to the file's text: one through its final line end
 * is the buffer's end (`fromDocument`).
 */
export function applyFormatting(
  ctx: ChangeContext,
  edits: readonly TextEdit[],
): boolean {
  const sorted = edits
    .map((edit) => fromDocument(ctx.buffer, edit))
    .sort(
      (a, b) =>
        a.range.startLineNumber - b.range.startLineNumber ||
        a.range.startColumn - b.range.startColumn,
    );
  for (let i = 1; i < sorted.length; i++) {
    if (!before(sorted[i - 1].range, sorted[i].range)) {
      ctx.error("E: フォーマッタの編集が重なっています");
      return false;
    }
  }
  for (const edit of sorted) ctx.edit(edit.range, edit.text);
  return true;
}
