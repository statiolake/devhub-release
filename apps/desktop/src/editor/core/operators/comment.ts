/**
 * `gc` (`:help commenting`, Neovim 0.10's built-in). The comment strings are
 * the language's (`ctx.language`): its line comment, or, for a language with
 * only a block comment (CSS, Markdown), that block around each line (`/* a
 * *\/`), as Neovim does with a `commentstring` like `/*%s*\/`.
 *
 * Blank lines are left as they are, and are no reason to comment. A line that
 * nothing is left of when uncommented becomes empty. A line of two targets (N
 * cursors) is toggled once, with the first.
 *
 * Left out: Neovim's `gc` text object (`dgc`, and `gcgc` uncommenting the
 * comment block around the cursor, as vim-commentary's `gcu`): `gcgc` is `gcc`
 * here.
 */

import { uncoded } from "../../../model/vimErrors";
import { rangeInLine } from "../../../model/rangeInLine";
import type { TextSpan } from "../../../model/textParts";
import type { ChangeContext } from "../context";
import type { Language } from "../languageFeatures";
import { onLine } from "../options/startofline";
import { defineOperator } from "../registry";
import { indentOf, isBlankLine, withoutTrailingBlanks } from "../text";
import { firstNonBlankOf, linesOf } from "../targets";

interface Parts {
  readonly left: string;
  readonly right: string;
}

function partsOf(language: Language): Parts | undefined {
  if (language.lineComment !== undefined)
    return { left: language.lineComment, right: "" };
  if (language.blockComment !== undefined)
    return { left: language.blockComment[0], right: language.blockComment[1] };
  return undefined;
}

/**
 * Where `line`'s comment strings are, as the stretches to delete: the
 * opening one with a space after it, the closing one with a space before it
 * and whatever blank follows. `undefined` for a line that is not commented.
 */
function commentSpans(
  line: string,
  { left, right }: Parts,
): { open: TextSpan; close: TextSpan | undefined } | undefined {
  const at = indentOf(line).length;
  if (!line.startsWith(left, at)) return undefined;
  const afterLeft = at + left.length;
  const openEnd = line[afterLeft] === " " ? afterLeft + 1 : afterLeft;
  if (right === "")
    return { open: { start: at, end: openEnd }, close: undefined };
  const end = withoutTrailingBlanks(line).length;
  const closeAt = end - right.length;
  if (closeAt < afterLeft || !line.startsWith(right, closeAt)) return undefined;
  const from =
    line[closeAt - 1] === " " && closeAt - 1 >= openEnd ? closeAt - 1 : closeAt;
  return {
    open: { start: at, end: Math.min(openEnd, from) },
    close: { start: from, end: line.length },
  };
}

function toggle(
  ctx: ChangeContext,
  lines: readonly number[],
  parts: Parts,
): void {
  const text = lines.map((l) => ctx.buffer.getLineContent(l));
  const filled = text.filter((t) => !isBlankLine(t));
  if (filled.length === 0) return;
  const range = (
    lineNumber: number,
    from: number,
    to: number,
  ): Parameters<ChangeContext["edit"]>[0] =>
    rangeInLine(lineNumber, from + 1, to + 1);
  if (filled.every((t) => commentSpans(t, parts) !== undefined)) {
    lines.forEach((lineNumber, i) => {
      const line = text[i];
      const spans = commentSpans(line, parts);
      if (!spans) return;
      const close = spans.close;
      const rest = line.slice(
        spans.open.end,
        close ? close.start : line.length,
      );
      if (isBlankLine(rest)) {
        ctx.edit(range(lineNumber, 0, line.length), "");
        return;
      }
      if (close) ctx.edit(range(lineNumber, close.start, close.end), "");
      ctx.edit(range(lineNumber, spans.open.start, spans.open.end), "");
    });
    return;
  }
  const indent = filled
    .map(indentOf)
    .reduce((a, b) => (b.length < a.length ? b : a));
  lines.forEach((lineNumber, i) => {
    const line = text[i];
    if (isBlankLine(line)) return;
    ctx.edit(range(lineNumber, indent.length, indent.length), `${parts.left} `);
    if (parts.right !== "")
      ctx.edit(range(lineNumber, line.length, line.length), ` ${parts.right}`);
  });
}

export const commentOperator = defineOperator({
  id: "comment",
  keys: ["gc"],
  run(ctx, targets) {
    const parts = partsOf(ctx.language);
    if (!parts) {
      ctx.error(uncoded(`'${ctx.language.id}' のコメント文字列がありません`));
      return;
    }
    ctx.markChanged(targets);
    const done = new Set<number>();
    for (const target of targets) {
      const { start: first, end: last } = linesOf(target);
      const lines: number[] = [];
      for (let l = first; l <= last; l++) if (!done.has(l)) lines.push(l);
      for (const l of lines) done.add(l);
      toggle(ctx, lines, parts);
      if (target.type === "line") {
        ctx.placeCursor(target.cursor, onLine(ctx, target.cursor, first));
      } else {
        ctx.placeCursor(target.cursor, (after) =>
          firstNonBlankOf(after.buffer, first),
        );
      }
    }
  },
});
