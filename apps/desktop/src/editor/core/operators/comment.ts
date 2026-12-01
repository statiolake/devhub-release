/**
 * `gc` (`:help commenting`, Neovim 0.10's built-in): toggle the comment of
 * the lines of the targets. `gcc` (and `gcgc`) toggles the cursor's line,
 * `{count}gcc` that many, visual `gc` the selected lines; `.` repeats it.
 *
 * The comment strings are the language's (`ctx.language`: Monaco's
 * language configuration): its line comment, or, for a language with only
 * a block comment (CSS, Markdown), that block around each line
 * (`/* a *\/`), as Neovim does with a `commentstring` like `/*%s*\/`. A
 * language with neither (plain text) fails with an error.
 *
 * The lines are uncommented when every line that has text is commented
 * (the comment string first after its indent, one space after it and
 * before a closing one dropped with it); otherwise the lines that have
 * text are all commented, the string and a space put at the smallest
 * indent of them. Blank lines are left as they are, and are no reason to
 * comment: only blank lines is no change. A line that nothing is left of
 * when uncommented becomes empty. Each target is toggled on its own; a line
 * of two targets (N cursors) is toggled once, with the first.
 *
 * The cursor goes to the first line of the target: keeping its screen
 * column ('nostartofline', as `>`) for a linewise one (`gcc`, `gcip`, visual
 * `V`), else to that line's first non-blank. Left out: Neovim's `gc` text object
 * (`dgc`, and `gcgc` uncommenting the comment block around the cursor, as
 * vim-commentary's `gcu`): `gcgc` is `gcc` here.
 */

import type { ChangeContext, OperatorTarget } from "../context";
import type { Language } from "../languageFeatures";
import { defineOperator } from "../registry";

/** The comment that opens (and, for a block comment, closes) a line. */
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

const indentOf = (line: string) => /^[ \t]*/u.exec(line)?.[0] ?? "";
const isBlank = (line: string) => /^[ \t]*$/u.test(line);

/**
 * Where `line`'s comment strings are, as 0-based `[from, to)` spans to
 * delete: the opening one with a space after it, the closing one with a
 * space before it and whatever blank follows. `undefined` for a line that
 * is not commented.
 */
function commentSpans(
  line: string,
  { left, right }: Parts,
): { open: [number, number]; close: [number, number] | undefined } | undefined {
  const at = indentOf(line).length;
  if (!line.startsWith(left, at)) return undefined;
  const afterLeft = at + left.length;
  const openEnd = line[afterLeft] === " " ? afterLeft + 1 : afterLeft;
  if (right === "") return { open: [at, openEnd], close: undefined };
  const end = line.trimEnd().length;
  const closeAt = end - right.length;
  if (closeAt < afterLeft || !line.startsWith(right, closeAt)) return undefined;
  const from =
    line[closeAt - 1] === " " && closeAt - 1 >= openEnd ? closeAt - 1 : closeAt;
  return {
    open: [at, Math.min(openEnd, from)],
    close: [from, line.length],
  };
}

/** The lines a target covers (a characterwise one ending at a line start leaves that line out, as `gq`). */
function targetLines(target: OperatorTarget): [number, number] {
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

function toggle(
  ctx: ChangeContext,
  lines: readonly number[],
  parts: Parts,
): void {
  const text = lines.map((l) => ctx.buffer.getLineContent(l));
  const filled = text.filter((t) => !isBlank(t));
  if (filled.length === 0) return;
  const range = (
    lineNumber: number,
    from: number,
    to: number,
  ): Parameters<ChangeContext["edit"]>[0] => ({
    startLineNumber: lineNumber,
    startColumn: from + 1,
    endLineNumber: lineNumber,
    endColumn: to + 1,
  });
  if (filled.every((t) => commentSpans(t, parts) !== undefined)) {
    lines.forEach((lineNumber, i) => {
      const line = text[i];
      const spans = commentSpans(line, parts);
      if (!spans) return;
      const close = spans.close;
      const rest = line.slice(spans.open[1], close ? close[0] : line.length);
      if (isBlank(rest)) {
        // Nothing left of the line: empty, no trailing indent.
        ctx.edit(range(lineNumber, 0, line.length), "");
        return;
      }
      if (close) ctx.edit(range(lineNumber, close[0], close[1]), "");
      ctx.edit(range(lineNumber, spans.open[0], spans.open[1]), "");
    });
    return;
  }
  // The smallest indent, by length, of the lines with text.
  const indent = filled
    .map(indentOf)
    .reduce((a, b) => (b.length < a.length ? b : a));
  lines.forEach((lineNumber, i) => {
    const line = text[i];
    if (isBlank(line)) return;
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
      ctx.error(`E: no comment string for '${ctx.language.id}'`);
      return;
    }
    const done = new Set<number>();
    for (const target of targets) {
      const [first, last] = targetLines(target);
      const lines: number[] = [];
      for (let l = first; l <= last; l++) if (!done.has(l)) lines.push(l);
      for (const l of lines) done.add(l);
      toggle(ctx, lines, parts);
      if (target.type === "line") {
        // 'nostartofline': the text moves under the cursor's screen column.
        const cursor = ctx.cursors.cursors[target.cursor];
        ctx.placeCursor(target.cursor, { lineNumber: first, x: cursor.wantX });
      } else {
        ctx.placeCursor(target.cursor, (after) => ({
          lineNumber: first,
          column: indentOf(after.buffer.getLineContent(first)).length + 1,
        }));
      }
    }
  },
});
