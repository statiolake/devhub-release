/**
 * `gq` and `gw` (`:help gq`, `:help gw`): format the lines of the targets
 * with Vim's own formatter at 'textwidth' (79 when it is 0): each paragraph
 * is joined and broken again, keeping the first line's indent and a comment
 * leader that every line of it has (`text.ts` `formatLines`). `gqq` `gww`
 * (and `gqgq` `gwgw`) format the cursor's line.
 *
 * The comment leader is the language's line comment (`ctx.language`:
 * `//` in Rust, `#` in Python), or, for a language without one, any of
 * Vim's default line-start leaders (`//` `#` `%`).
 *
 * `gq` leaves the cursor on the first non-blank of the last formatted line;
 * `gw` keeps it on the same text (the same word, and the same place in it).
 * `gq` is a language server's range formatter when one provides it
 * (`formatting.ts`, LS9, `docs/editor-extensions.md` "Features, keys and how
 * each is drawn"); `gw` never is (`:help gw`: 'formatprg' and 'formatexpr'
 * are not used by it).
 */

import type { ChangeContext, OperatorTarget, Place } from "../context";
import { textwidth } from "../options/o4";
import { tabstop } from "../options/indent";
import { formatSpans, mergeSpans } from "../formatting";
import { defineOperator } from "../registry";
import { formatLines } from "../text";

/** The comment leaders of Vim's default 'comments' that are a line start. */
const LEADERS = ["//", "#", "%"] as const;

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

function leaderOf(
  lines: readonly string[],
  lineComment: string | undefined,
): string | undefined {
  const first = lines.find((l) => l.trim() !== "")?.trimStart() ?? "";
  const leaders: readonly string[] =
    lineComment === undefined ? LEADERS : [lineComment];
  return leaders.find((l) => first.startsWith(l));
}

const firstNonBlank = (text: string) =>
  (/^[ \t]*/u.exec(text)?.[0].length ?? 0) + 1;

/** How many characters that are not blank (leader aside) precede `column` in `lines[line]` and the lines before. */
function textBefore(
  lines: readonly string[],
  line: number,
  column: number,
  leader: string | undefined,
): number {
  const strip = (l: string) =>
    leader && l.trimStart().startsWith(leader)
      ? l.length - l.trimStart().length + leader.length
      : 0;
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
  leader: string | undefined,
): { line: number; column: number } {
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const lead =
      leader && text.trimStart().startsWith(leader)
        ? text.length - text.trimStart().length + leader.length
        : 0;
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
  const width = ctx.option(textwidth) || 79;
  const tabSize = ctx.option(tabstop);
  const lineComment = ctx.language.lineComment;
  for (const target of targets) {
    const [start, last] = linesOf(target);
    const before: string[] = [];
    for (let l = start; l <= last; l++)
      before.push(ctx.buffer.getLineContent(l));
    const leader = leaderOf(before, lineComment);
    const out = formatLines(before, width, leader, tabSize);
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
  keys: ["gq"],
  run(ctx, targets) {
    if (ctx.features.provides("rangeFormatting")) formatByServer(ctx, targets);
    else format(ctx, targets, false);
  },
});

export const formatKeepOperator = defineOperator({
  id: "formatKeep",
  keys: ["gw"],
  run(ctx, targets) {
    format(ctx, targets, true);
  },
});
