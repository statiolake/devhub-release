/**
 * `:global` and `:vglobal` (`:help :g`): mark the lines of the range
 * (default: the whole buffer) that match a pattern (`:g!` and `:v`: that do
 * not), then run an ex command on each marked line in turn, the cursor on
 * it. The marks follow the commands' edits (`followGlobalLines`): a line
 * they delete, or join to the one before, is not visited. The whole line is
 * one undo step (`runEx`); a command that fails stops it. The cursor stays
 * where the last command left it.
 *
 * `:g/pat/` and `:g/pat/p` show the matching lines (there is no `:print`
 * entry; `p` is `:g`'s default). With no match, that nothing was found is
 * a message, not an error, as in Vim. `:g` and `:v` make the pattern the last search and
 * substitute pattern.
 */

import { withoutIndent } from "../../text";
import { coded, vimError } from "../../../../model/vimErrors";
import { spanHas, linesIn } from "../../lineSpans";
import { lineEnd } from "../../buffer";
import { deletedLines } from "../../actions/marks";
import { LineReader, mayDelimit } from "../../../../model/lineHead";
import { mapPos } from "../../cursors";
import type { ExContext, Pos } from "../../context";
import { primaryOf, type TextEdit } from "../../types";
import { defineEx, defineHook, defineState } from "../../registry";
import {
  compiled,
  joinedLines,
  casedFor,
  patternShown,
  takePattern,
  type Pattern,
} from "../../search";
import { lastSubstitute, NO_FLAGS } from "../lastSubstitute";

/** The lines still to visit, as the positions of their ends; `undefined` when no `:g` is running. */
const marked = defineState<readonly Pos[] | undefined>({
  id: "global.marked",
  scope: "buffer",
  init: () => undefined,
});

/** `/pat/cmd`: the pattern and the command (default `p`); `undefined` for a delimiter that is a letter or blank. */
export function parseGlobal(
  args: string,
): (Pattern & { readonly command: string }) | undefined {
  const d = args[0];
  if (!mayDelimit(d)) return undefined;
  const r = new LineReader(args, 1);
  const { text: pattern, typed } = r.pattern(d);
  const command = withoutIndent(args.slice(r.i));
  return { pattern, typed, command: command === "" ? "p" : command };
}

/**
 * Whether `edit` leaves no line in place of line `lineNumber`: it deletes
 * it, or joins it to the one before (as many of the lines after the edit's
 * first go as it has fewer line breaks than it takes).
 */
function takesAway(edit: TextEdit, lineNumber: number): boolean {
  const whole = deletedLines(edit);
  if (whole) return spanHas(whole, lineNumber);
  const { range, text } = edit;
  const into = lineNumber - range.startLineNumber;
  const wholeLines = range.startColumn === 1 && range.endColumn === 1;
  const last = wholeLines ? range.endLineNumber - 1 : range.endLineNumber;
  return into > 0 && lineNumber <= last && into > text.split("\n").length - 1;
}

/** The marked lines follow the edits: a line deleted or joined to the one before goes. */
export const followGlobalLines = defineHook({
  id: "global.followLines",
  on: "bufferChange",
  run(ctx, event) {
    const lines = ctx.get(marked);
    if (lines === undefined) return;
    const edits = event.changes;
    const next: Pos[] = [];
    for (const pos of lines) {
      if (edits.some((e) => takesAway(e, pos.lineNumber))) continue;
      next.push(mapPos(pos, edits, "left").pos);
    }
    ctx.set(marked, next);
  },
});

function run(
  ctx: ExContext,
  args: string,
  invert: boolean,
  hasRange: boolean,
): void {
  const running = ctx.get(marked) !== undefined;
  if (running && hasRange) {
    ctx.error(coded("E147", ":global の中では範囲付きの :global を使えません"));
    return;
  }
  const parsed =
    args === "" ? { pattern: "", command: "p" } : parseGlobal(args);
  if (parsed === undefined) {
    ctx.error(coded("E146", "正規表現は英字では区切れません"));
    return;
  }
  const { command } = parsed;
  const wanted = takePattern(ctx, parsed);
  if ("error" in wanted) {
    ctx.error(wanted.error);
    return;
  }
  const { pattern, typed, noSmartcase } = wanted;
  const substitute = ctx.get(lastSubstitute);
  ctx.set(lastSubstitute, {
    pattern,
    typed,
    noSmartcase: noSmartcase === true,
    replacement: substitute?.replacement,
    flags: substitute?.flags ?? NO_FLAGS,
  });

  // the lines of the range: where a match starts (one pass over the text)
  const lineCount = ctx.buffer.getLineCount();
  const spans = running
    ? [
        {
          start: primaryOf(ctx.cursors).head.lineNumber,
          end: primaryOf(ctx.cursors).head.lineNumber,
        },
      ]
    : (ctx.command.spans ?? [{ start: 1, end: lineCount }]);
  const text = joinedLines(ctx.buffer);
  const regex = compiled(casedFor(ctx, wanted));
  const hit = new Set<number>();
  for (const span of spans) {
    for (let l = span.start; l <= span.end; ) {
      regex.lastIndex = text.startOf(l);
      const m = regex.exec(text.value);
      if (!m) break;
      const line = text.lineAt(m.index);
      if (line > span.end) break;
      hit.add(line);
      l = line + 1;
    }
  }
  const lines = linesIn(spans).filter((l) => hit.has(l) !== invert);
  if (lines.length === 0) {
    ctx.message(
      invert
        ? `パターンが全ての行で見つかりました: ${patternShown(wanted)}`
        : vimError.notFound(patternShown(wanted)).words,
    );
    return;
  }
  if (command === "p") {
    ctx.message(lines.map((l) => ctx.buffer.getLineContent(l)).join("\n"));
    return;
  }
  ctx.markJump();
  const outer = ctx.get(marked);
  ctx.set(
    marked,
    lines.map((l) => lineEnd(ctx.buffer, l)),
  );
  try {
    for (;;) {
      const todo = ctx.get(marked);
      if (todo === undefined || todo.length === 0) break;
      const [line, ...rest] = todo;
      ctx.set(marked, rest);
      ctx.placeCursors([{ lineNumber: line.lineNumber, column: 1 }], 0);
      if (!ctx.runEx(command)) break;
    }
  } finally {
    ctx.set(marked, outer);
  }
}

export const global = defineEx({
  name: "global",
  title: "パターンに一致する行ごとにコマンドを実行する",
  english: "Run a command on each line matching a pattern",
  abbreviation: "g",
  range: true,
  bang: true,
  args: "raw",
  text: true,
  run(ctx, command) {
    run(ctx, command.args, command.bang, command.spans !== undefined);
  },
});

export const vglobal = defineEx({
  name: "vglobal",
  title: "パターンに一致しない行ごとにコマンドを実行する",
  english: "Run a command on each line not matching a pattern",
  abbreviation: "v",
  range: true,
  args: "raw",
  text: true,
  run(ctx, command) {
    run(ctx, command.args, true, command.spans !== undefined);
  },
});
