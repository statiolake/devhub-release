/**
 * `:global` and `:vglobal` (`:help :g`). The marked lines follow the commands'
 * edits (`followGlobalLines`): one they delete, or join to the one before, is
 * not visited. A command that says an error stops it (`:s` that finds nothing
 * on a line says none here). The cursor stays where the last command left it:
 * each begins at column 1 and knows of no other (Neovim's `:t` and `:m` go back
 * to the column from before `:g`).
 *
 * `:g/pat/` and `:g/pat/p` show the matching lines and move nothing (there is
 * no `:print` entry; `p` is `:g`'s default). With no match, that nothing was
 * found is a message, not an error, as in Vim.
 */

import { withoutIndent } from "../../text";
import { coded, vimError } from "../../../../model/vimErrors";
import { linesTaken, spanHas, linesIn } from "../../lineSpans";
import { lineEnd } from "../../buffer";
import { deletedLines } from "../../actions/marks";
import { LineReader, mayDelimit } from "../../../../model/lineHead";
import { mapPos } from "../../cursors";
import type { ExContext, Pos } from "../../context";
import {
  isEmptyRange,
  posEquals,
  rangeStart,
  type TextEdit,
} from "../../types";
import { defineEx, defineHook, defineState } from "../../registry";
import {
  compiled,
  joinedLines,
  casedFor,
  patternShown,
  takePattern,
  type Pattern,
} from "../../search";
import { exSpans } from "../dispatch";
import { lastSubstitute, NO_FLAGS } from "../lastSubstitute";

/** The lines still to visit, as the positions of their ends; `undefined` when no `:g` is running. */
const marked = defineState<readonly Pos[] | undefined>({
  id: "global.marked",
  scope: "buffer",
  init: () => undefined,
});

export const inGlobal = (ctx: Pick<ExContext, "get">): boolean =>
  ctx.get(marked) !== undefined;

/** `undefined` for a delimiter that is a letter or blank. */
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
 * first go as it has fewer line breaks than it takes). An empty line joined
 * with the next is the same edit as that line deleted, and read as that: the
 * joined line is still to come (`:g/^/j`; Neovim is past it).
 */
function takesAway(edit: TextEdit, lineNumber: number): boolean {
  const whole = deletedLines(edit);
  if (whole) return spanHas(whole, lineNumber);
  const { range, text } = edit;
  const into = lineNumber - range.startLineNumber;
  const last = linesTaken(range)?.end ?? range.endLineNumber;
  return into > 0 && lineNumber <= last && into > text.split("\n").length - 1;
}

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
      // On an empty line its end is its start: lines put before it move it.
      const pushed = edits.some(
        ({ range, text }) =>
          isEmptyRange(range) &&
          posEquals(rangeStart(range), pos) &&
          text.endsWith("\n"),
      );
      next.push(mapPos(pos, edits, pushed ? "right" : "left").pos);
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
  const checked = takePattern(ctx, parsed);
  if (checked.kind === "refused") {
    ctx.error(checked.refusal);
    return;
  }
  const wanted = checked.value;
  const { pattern, typed, noSmartcase } = wanted;
  const substitute = ctx.get(lastSubstitute);
  ctx.set(lastSubstitute, {
    pattern,
    typed,
    noSmartcase: noSmartcase === true,
    replacement: substitute?.replacement,
    flags: substitute?.flags ?? NO_FLAGS,
  });

  // Where a match starts: one pass over the text.
  const spans = exSpans(ctx, ctx.command, running ? "." : "%");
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
  ctx.markJump("always");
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
      if (!ctx.runEx(command, { keepJumps: true }) && ctx.refused) break;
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
