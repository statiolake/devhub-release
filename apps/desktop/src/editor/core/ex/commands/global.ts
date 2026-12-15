/**
 * `:global` and `:vglobal` (`:help :g`): mark the lines of the range
 * (default: the whole buffer) that match a pattern (`:g!` and `:v`: that do
 * not), then run an ex command on each marked line in turn, the cursor on
 * it. The marks follow the commands' edits (`followGlobalLines`): a line
 * they delete, or join to the one before, is not visited. The whole line is
 * one undo step (`runEx`); a command that fails stops it. After it the
 * cursor is on the first non-blank of the line the last command left it on.
 *
 * `:g/pat/` and `:g/pat/p` show the matching lines (there is no `:print`
 * entry; `p` is `:g`'s default). With no match `Pattern not found` is a
 * message, as Vim's. `:g` and `:v` make the pattern the last search and
 * substitute pattern.
 */

import { mapPos } from "../../cursors";
import type { ExContext, Pos } from "../../context";
import type { TextEdit } from "../../types";
import { defineEx, defineHook, defineState } from "../../registry";
import {
  lastSearch,
  patternMatchCase,
  regexError,
  searchMatchCase,
} from "../../search";
import { ignorecase, smartcase } from "../../options/s1";
import { lastSubstitute } from "./substitute";

/** The lines still to visit, as the positions of their ends; `undefined` when no `:g` is running. */
const marked = defineState<readonly Pos[] | undefined>({
  id: "global.marked",
  scope: "buffer",
  init: () => undefined,
});

/** `/pat/cmd`: the pattern and the command (default `p`); `undefined` for a delimiter that is a letter or blank. */
export function parseGlobal(
  args: string,
): { pattern: string; command: string } | undefined {
  const d = args[0];
  if (d === undefined || /[A-Za-z0-9\s"|]/u.test(d)) return undefined;
  let i = 1;
  let pattern = "";
  while (i < args.length && args[i] !== d) {
    if (args[i] === "\\" && i + 1 < args.length) {
      pattern += args[i + 1] === d ? d : args[i] + args[i + 1];
      i += 2;
      continue;
    }
    pattern += args[i++];
  }
  const command = i < args.length ? args.slice(i + 1).trimStart() : "";
  return { pattern, command: command === "" ? "p" : command };
}

/** Whether an edit deleted whole lines (their ends are gone with them). */
function deletesLines(edit: TextEdit): boolean {
  const { range, text } = edit;
  return (
    text === "" &&
    range.startColumn === 1 &&
    range.endColumn === 1 &&
    range.endLineNumber > range.startLineNumber
  );
}

/** The marked lines follow the edits: a deleted line goes, lines joined into one are visited once. */
export const followGlobalLines = defineHook({
  id: "global.followLines",
  on: "bufferChange",
  run(ctx, event) {
    const lines = ctx.get(marked);
    if (lines === undefined) return;
    const edits: TextEdit[] = event.changes.map((c) => ({
      range: c.range,
      text: c.text,
    }));
    const next: Pos[] = [];
    for (const pos of lines) {
      const gone = edits.some(
        (e) =>
          deletesLines(e) &&
          pos.lineNumber >= e.range.startLineNumber &&
          pos.lineNumber <= e.range.endLineNumber - 1,
      );
      if (gone) continue;
      const mapped = mapPos(pos, edits, "left");
      if (mapped.deleted) continue;
      const last = next[next.length - 1];
      if (last && last.lineNumber === mapped.pos.lineNumber) continue;
      next.push(mapped.pos);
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
    ctx.error("E147: :global の中では範囲付きの :global を使えません");
    return;
  }
  const last = ctx.get(lastSearch);
  let pattern: string;
  let command: string;
  if (args.trim() === "") {
    if (last === undefined) {
      ctx.error("E35: 以前の検索パターンがありません");
      return;
    }
    pattern = last.pattern;
    command = "p";
  } else {
    const parsed = parseGlobal(args);
    if (parsed === undefined) {
      ctx.error("E146: 正規表現は英字では区切れません");
      return;
    }
    command = parsed.command;
    if (parsed.pattern === "") {
      if (last === undefined) {
        ctx.error("E35: 以前の検索パターンがありません");
        return;
      }
      pattern = last.pattern;
    } else pattern = parsed.pattern;
  }
  const usesLast = last !== undefined && pattern === last.pattern;
  const invalid = regexError(pattern);
  if (invalid !== undefined) {
    ctx.error(`E383: 検索パターンが正しくありません: ${pattern} (${invalid})`);
    return;
  }
  const matchCase =
    usesLast && last
      ? searchMatchCase(last, ctx.option(ignorecase), ctx.option(smartcase))
      : patternMatchCase(
          pattern,
          ctx.option(ignorecase),
          ctx.option(smartcase),
        );
  ctx.set(lastSearch, {
    pattern,
    backwards: last?.backwards ?? false,
    offset: last?.offset,
  });
  const substitute = ctx.get(lastSubstitute);
  ctx.set(lastSubstitute, {
    pattern,
    noSmartcase: false,
    replacement: substitute?.replacement ?? "",
    flags: substitute?.flags ?? {
      all: false,
      ask: false,
      count: false,
      error: true,
      print: false,
      number: false,
      list: false,
      ignoreCase: undefined,
    },
  });

  // the lines of the range: where a match starts (one pass over the text)
  const lineCount = ctx.buffer.getLineCount();
  const spans = running
    ? [
        {
          start: ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber,
          end: ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber,
        },
      ]
    : (ctx.command.spans ?? [{ start: 1, end: lineCount }]);
  const starts: number[] = [];
  const parts: string[] = [];
  let at = 0;
  for (let l = 1; l <= lineCount; l++) {
    const text = ctx.buffer.getLineContent(l);
    starts.push(at);
    parts.push(text);
    at += text.length + 1;
  }
  const value = parts.join("\n");
  const regex = new RegExp(pattern, matchCase ? "gmu" : "gimu");
  const hit = new Set<number>();
  for (const span of spans) {
    for (let l = span.start; l <= span.end; ) {
      regex.lastIndex = starts[l - 1];
      const m = regex.exec(value);
      if (!m) break;
      let lo = 0;
      let hi = lineCount - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= m.index) lo = mid;
        else hi = mid - 1;
      }
      // the line the match starts on
      if (lo + 1 > span.end) break;
      hit.add(lo + 1);
      l = lo + 2;
    }
  }
  const lines: number[] = [];
  for (const span of spans) {
    for (let l = span.start; l <= span.end; l++) {
      if (hit.has(l) !== invert) lines.push(l);
    }
  }
  if (lines.length === 0) {
    ctx.message(
      invert
        ? `パターンが全ての行で見つかりました: ${pattern}`
        : `見つかりません: ${pattern}`,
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
    lines.map((l) => ({
      lineNumber: l,
      column: ctx.buffer.getLineMaxColumn(l),
    })),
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
  // As Vim's: the cursor on the first non-blank of the line the commands
  // left it on (`ctx.cursors` is where it was before them).
  const now = ctx.cursorsNow;
  const lineNumber = now.cursors[now.primary].head.lineNumber;
  const text = ctx.buffer.getLineContent(lineNumber);
  const blank = text.search(/\S/u);
  ctx.placeCursors(
    [{ lineNumber, column: blank >= 0 ? blank + 1 : Math.max(text.length, 1) }],
    0,
  );
}

export const global = defineEx({
  name: "global",
  title: "パターンに一致する行ごとにコマンドを実行する",
  english: "Run a command on each line matching a pattern",
  abbrev: "g",
  range: true,
  bang: true,
  args: "raw",
  run(ctx, command) {
    run(ctx, command.args, command.bang, command.spans !== undefined);
  },
});

export const vglobal = defineEx({
  name: "vglobal",
  title: "パターンに一致しない行ごとにコマンドを実行する",
  english: "Run a command on each line not matching a pattern",
  abbrev: "v",
  range: true,
  args: "raw",
  run(ctx, command) {
    run(ctx, command.args, true, command.spans !== undefined);
  },
});
