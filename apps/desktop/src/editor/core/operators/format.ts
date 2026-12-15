/**
 * `gq` and `gw` (`:help gq`, `:help gw`): format the lines of the targets
 * with Vim's own formatter at `editor.text_width` (79 when it is 0): each
 * paragraph is joined and broken again as the 'formatoptions' settings say
 * (`textFormat.ts` `formatLines`: the comment leader, the numbered lists,
 * the multibyte breaks and joins). `gqq` `gww` (and `gqgq` `gwgw`) format
 * the cursor's line.
 *
 * `gq` leaves the cursor on the first non-blank of the last formatted line;
 * `gw` keeps it on the same text (the same word, and the same place in it).
 * `gq` is a language server's range formatter when one provides it
 * (`formatting.ts`, `docs/editor-extensions.md` "Features, keys and how
 * each is drawn"); `gw` never is (`:help gw`: 'formatprg' and 'formatexpr'
 * are not used by it).
 */

import type { ChangeContext, OperatorTarget, Place } from "../context";
import { formatSettings } from "../options/formatoptions";
import { formatSpans, mergeSpans } from "../formatting";
import { defineOperator } from "../registry";
import { formatLines, leaderAt } from "../textFormat";

/** The lines a target covers (a characterwise one ending at a line start leaves that line out). */
function linesOf(target: OperatorTarget): [number, number] {
  if (target.type === "char") {
    const { startLineNumber, endLineNumber, endColumn } = target.range;
    return [
      startLineNumber,
      endColumn === 1 && endLineNumber > startLineNumber
        ? endLineNumber - 1
        : endLineNumber,
    ];
  }
  return [target.startLine, target.endLine];
}

const firstNonBlank = (text: string) =>
  (/^[ \t]*/u.exec(text)?.[0].length ?? 0) + 1;

/** Where a line's text starts, its comment leader aside. */
type LeaderEnd = (line: string) => number;

/** How many characters that are not blank (leader aside) precede `column` in `lines[line]` and the lines before. */
function textBefore(
  lines: readonly string[],
  line: number,
  column: number,
  strip: LeaderEnd,
): number {
  let n = 0;
  for (let i = 0; i <= line; i++) {
    const text = lines[i];
    const from = Math.min(strip(text), i === line ? column : text.length);
    const to = i === line ? column : text.length;
    n += text.slice(from, to).replace(/\s/gu, "").length;
  }
  return n;
}

/** The position in `lines` with `n` non-blank characters (leader aside) before it. */
function placeAfterText(
  lines: readonly string[],
  n: number,
  strip: LeaderEnd,
): { line: number; column: number } {
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const lead = strip(text);
    for (let c = lead; c < text.length; c++) {
      if (/\s/u.test(text[c])) continue;
      if (seen === n) return { line: i, column: c };
      seen++;
    }
  }
  const last = lines.length - 1;
  return { line: last, column: lines[last].length };
}

function format(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  keep: boolean,
): void {
  const settings = formatSettings(ctx);
  const width = settings.textWidth || 79;
  const tokens = settings.formatComments ? settings.tokens : [];
  const leader: LeaderEnd = (l) => leaderAt(l, tokens)?.end ?? 0;
  for (const target of targets) {
    const [start, last] = linesOf(target);
    const before: string[] = [];
    for (let l = start; l <= last; l++)
      before.push(ctx.buffer.getLineContent(l));
    const out = formatLines(before, width, settings);
    const head = ctx.cursors.cursors[target.cursor].head;

    // Only the lines that differ are replaced, so marks elsewhere stay.
    const limit = Math.min(before.length, out.length) - 1;
    let p = 0;
    while (p < limit && before[p] === out[p]) p++;
    let s = 0;
    while (
      s < limit - p &&
      before[before.length - 1 - s] === out[out.length - 1 - s]
    )
      s++;
    const changed =
      before.length !== out.length || before.some((l, i) => l !== out[i]);
    const edit = changed
      ? ctx.edit(
          {
            startLineNumber: start + p,
            startColumn: 1,
            endLineNumber: last - s,
            endColumn: ctx.buffer.getLineMaxColumn(last - s),
          },
          out.slice(p, out.length - s).join(ctx.buffer.getEOL()),
        )
      : undefined;
    const inside = head.lineNumber >= start && head.lineNumber <= last;
    const cursorText = textBefore(
      before,
      head.lineNumber - start,
      head.column - 1,
      leader,
    );

    ctx.placeCursor(target.cursor, (after): Place => {
      // The line the formatted text starts on, after every cursor's edit.
      const top = edit
        ? after.rangeOf(edit).startLineNumber - p
        : after.map({ lineNumber: start, column: 1 }).lineNumber;
      if (keep) {
        if (!inside) return after.map(head);
        const text: string[] = [];
        for (let i = 0; i < out.length; i++)
          text.push(after.buffer.getLineContent(top + i));
        const at = placeAfterText(text, cursorText, leader);
        return { lineNumber: top + at.line, column: at.column + 1 };
      }
      const lineNumber = top + out.length - 1;
      return {
        lineNumber,
        column: firstNonBlank(after.buffer.getLineContent(lineNumber)),
      };
    });
  }
}

/** `gq` with a language server: its range formatter on the lines, the cursor on the last one's first non-blank. */
function formatByServer(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
): void {
  const spans = mergeSpans(
    targets.map((t) => {
      const [start, end] = linesOf(t);
      return { start, end };
    }),
  );
  formatSpans(ctx, spans, (after) => {
    for (const target of targets) {
      const last = linesOf(target)[1];
      after.placeCursor(target.cursor, (placed) => {
        const lineNumber = placed.map({
          lineNumber: last,
          column: 1,
        }).lineNumber;
        return {
          lineNumber,
          column: Math.min(
            firstNonBlank(placed.buffer.getLineContent(lineNumber)),
            Math.max(1, placed.buffer.getLineMaxColumn(lineNumber) - 1),
          ),
        };
      });
    }
  });
}

export const formatOperator = defineOperator({
  id: "format",
  keys: [],
  run(ctx, targets) {
    if (ctx.features.provides("rangeFormatting")) formatByServer(ctx, targets);
    else format(ctx, targets, false);
  },
});

export const formatKeepOperator = defineOperator({
  id: "formatKeep",
  keys: ["gw", "gq"],
  run(ctx, targets) {
    format(ctx, targets, true);
  },
});
