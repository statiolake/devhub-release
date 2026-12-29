/**
 * `gq` and `gw` (`:help gq`, `:help gw`): format the lines of the targets
 * with Vim's own formatter at `editor.text_width` (79 when it is 0): each
 * paragraph is joined and broken again as the 'formatoptions' settings say
 * (`textFormat.ts` `formatLines`: the comment leader, the numbered lists,
 * the multibyte breaks and joins). `gqq` `gww` (and `gqgq` `gwgw`) format
 * the cursor's line, or `count` lines from it. (Neovim's `gww` is `gw` and
 * the motion `w`, so that its `3gww` is the lines of three words: the same
 * as `gwgw` only without a count. Here a doubled operator is its lines.)
 *
 * `gq` leaves the cursor on the first non-blank of the last formatted line;
 * `gw` keeps it on the same text (the same character, or the same place in
 * the blanks before one).
 * `gq` is a language server's range formatter when one provides it
 * (`formatting.ts`, `docs/language-servers.md` "Features, keys and how
 * each is drawn"); `gw` never is (`:help gw`: 'formatprg' and 'formatexpr'
 * are not used by it).
 */

import { sharedEnds } from "../../../model/lineDiff";
import { mergeSharing, mergeTouching, wholeLines } from "../lineSpans";
import type { AfterEdits, ChangeContext, OperatorTarget } from "../context";
import { formatSettings } from "../options/formatoptions";
import { widthOf } from "../options/textwidth";
import { formatSpans } from "../formatting";
import { defineOperator } from "../registry";
import { formatLines, formattedLeader } from "../textFormat";
import { firstNonBlankOf, linesBetween, linesOf } from "../targets";
import { indentOf, isBlank, isBlankLine, withoutTrailingBlanks } from "../text";

/** Where a line's text starts, its comment leader aside. */
type LeaderEnd = (line: string) => number;

/** Where the cursor is in the text formatted, in what formatting leaves as it is. */
interface InText {
  /** The blank lines, and the characters that are not blank (leaders aside), before it. */
  readonly blankLines: number;
  readonly characters: number;
  /** It is on a blank line. */
  readonly onBlankLine: boolean;
  /** How far into its line's indent it is, when it is there. */
  readonly indent: number | undefined;
  /** How far before the next character of its line it is, or, with none, past the last. */
  readonly ahead: number | undefined;
  readonly behind: number;
}

const charactersOf = (text: string): number =>
  text.replace(/[ \t]/gu, "").length;

function inText(
  lines: readonly string[],
  line: number,
  column: number,
  strip: LeaderEnd,
): InText {
  const above = lines.slice(0, line).map((l) => l.slice(strip(l)));
  const text = lines[line];
  const lead = strip(text);
  const before = text.slice(Math.min(lead, column), column);
  const rest = text.slice(Math.max(lead, column));
  return {
    blankLines: above.filter(isBlankLine).length,
    characters: [...above, before].reduce((n, l) => n + charactersOf(l), 0),
    onBlankLine: isBlankLine(text.slice(lead)),
    indent: isBlankLine(before) && isBlank(rest[0]) ? before.length : undefined,
    ahead: isBlankLine(rest) ? undefined : indentOf(rest).length,
    behind: before.length - withoutTrailingBlanks(before).length,
  };
}

/** The place in the formatted `lines` that is `at`: the same character, or as near to it in the blanks as there still are. */
function placeOf(
  lines: readonly string[],
  at: InText,
  strip: LeaderEnd,
): { line: number; column: number } {
  let blankLines = 0;
  let seen = 0;
  let after = { line: 0, column: 0 };
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const lead = strip(text);
    if (isBlankLine(text.slice(lead))) {
      if (at.onBlankLine && blankLines === at.blankLines)
        return { line: i, column: Math.min(lead + at.behind, text.length) };
      blankLines++;
      continue;
    }
    for (let c = lead; c < text.length; c++) {
      if (isBlank(text[c])) continue;
      if (seen === at.characters && at.ahead !== undefined) {
        const first = isBlankLine(text.slice(lead, c));
        if (first && at.indent !== undefined)
          return { line: i, column: Math.min(lead + at.indent, c) };
        const blanks = first
          ? c - lead
          : c - withoutTrailingBlanks(text.slice(0, c)).length;
        return { line: i, column: c - Math.min(at.ahead, blanks) };
      }
      seen++;
      if (seen === at.characters) after = { line: i, column: c + 1 };
    }
  }
  // After the last character of its line: in the blanks there still are.
  const blanks = indentOf(lines[after.line].slice(after.column)).length;
  return {
    line: after.line,
    column: after.column + Math.min(at.behind, blanks),
  };
}

function format(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  keep: boolean,
): void {
  ctx.markChanged(targets);
  const settings = formatSettings(ctx);
  const width = widthOf(settings.textWidth);
  const leader: LeaderEnd = (l) => formattedLeader(l, settings)?.end ?? 0;
  for (const { start, end: last } of mergeSharing(targets.map(linesOf))) {
    const before = linesBetween(ctx.buffer, { start, end: last });
    const out = formatLines(before, width, settings);

    // Only the lines that differ are replaced, so marks elsewhere stay.
    const limit = Math.min(before.length, out.length) - 1;
    const shared = sharedEnds(before, out);
    const p = Math.min(shared.head, limit);
    const s = Math.min(shared.tail, limit - p);
    const changed =
      before.length !== out.length || before.some((l, i) => l !== out[i]);
    const edit = changed
      ? ctx.edit(
          wholeLines(ctx.buffer, { start: start + p, end: last - s }),
          out.slice(p, out.length - s).join(ctx.buffer.getEOL()),
        )
      : undefined;
    // The line the formatted text starts on, after every edit.
    const topOf = (after: AfterEdits) =>
      edit
        ? after.rangeOf(edit).startLineNumber - p
        : after.map({ lineNumber: start, column: 1 }).lineNumber;
    if (keep) {
      // Each cursor on these lines, one whose target was merged too.
      ctx.cursors.cursors.forEach(({ head }, index) => {
        if (head.lineNumber < start || head.lineNumber > last) return;
        const row = head.lineNumber - start;
        const at = inText(before, row, head.column - 1, leader);
        ctx.placeCursor(index, (after) => {
          const top = topOf(after);
          const span = { start: top, end: top + out.length - 1 };
          const place = placeOf(linesBetween(after.buffer, span), at, leader);
          return { lineNumber: top + place.line, column: place.column + 1 };
        });
      });
      continue;
    }
    for (const target of targets) {
      const lines = linesOf(target);
      if (lines.start >= start && lines.end <= last)
        ctx.placeCursor(target.cursor, (after) =>
          firstNonBlankOf(after.buffer, topOf(after) + out.length - 1),
        );
    }
  }
}

/** `gq` with a language server: its range formatter on the lines, the cursor on the last one's first non-blank. */
function formatByServer(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
): void {
  const spans = mergeTouching(targets.map(linesOf));
  formatSpans(ctx, spans, (after) => {
    for (const target of targets) {
      const last = linesOf(target).end;
      after.placeCursor(target.cursor, (placed) => {
        const lineNumber = placed.map({
          lineNumber: last,
          column: 1,
        }).lineNumber;
        return firstNonBlankOf(placed.buffer, lineNumber);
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
