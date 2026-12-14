/**
 * Ex commands on lines (`:help :d`, `:help :m` ...). F4's sample holds
 * `:{n}`; E2 adds `:d :y :m :t :co :j :> :< :pu :norm :sort :ret :le :ri
 * :ce` here (`:undo :redo :ma :k :@` and the lists are `info.ts`'s).
 *
 * A range typed is one span (or the spans `ex/dispatch.ts` makes of it);
 * without one each command has its default, `.` (every cursor's line) or
 * `%` (the whole buffer). Every command runs once with all its spans, so an
 * ex line is one undo step however many cursors there are.
 */

import type { ExCommand, ExContext, Pos, Range } from "../../context";
import { parseKeys } from "../../keys";
import { expandtab, shiftwidth, tabstop } from "../../options/indent";
import { textwidth } from "../../options/o4";
import { formatSettings } from "../../options/formatoptions";
import { joinRules, joinStep } from "../../textFormat";
import { ignorecase, smartcase } from "../../options/s1";
import { defineEx, type ExEntry } from "../../registry";
import { lastSearch, patternMatchCase, regexError } from "../../search";
import { vcolOf } from "../../text";
import type { Key } from "../../types";
import {
  exSpans,
  parseExCommand,
  resolveCommand,
  type Span,
} from "../dispatch";

/** `:{n}`: a line that is only a range goes to its last line, keeping the column ('nostartofline'). */
export const gotoLine = defineEx({
  name: "",
  title: "その行に移動する",
  range: true,
  run(ctx, command) {
    const spans = command.spans ?? [];
    const last = spans[spans.length - 1]?.end ?? 1;
    const line = Math.min(Math.max(last, 1), ctx.buffer.getLineCount());
    const primary = ctx.cursors.cursors[ctx.cursors.primary];
    ctx.markJump();
    ctx.placeCursors([{ lineNumber: line, x: primary.wantX }], 0);
  },
});

// ---- helpers ---------------------------------------------------------------------

const indentOf = (line: string) => /^[ \t]*/u.exec(line)?.[0] ?? "";
const firstNonBlank = (text: string) => indentOf(text).length + 1;

/** The lines `start`..`end` of the buffer. */
function linesOf(ctx: ExContext, span: Span): string[] {
  const out: string[] = [];
  for (let l = span.start; l <= span.end; l++) {
    out.push(ctx.buffer.getLineContent(l));
  }
  return out;
}

/** The register a command was given: `undefined` for none, else a name that may be written. */
function writableRegister(
  ctx: ExContext,
  command: ExCommand,
): { readonly name: string | undefined } | undefined {
  const name = command.register;
  if (name === undefined) return { name };
  if (!ctx.registers.isValid(name) || /^[.:/%]$/u.test(name)) {
    ctx.error(`E354: レジスタ名が正しくありません: '${name}'`);
    return undefined;
  }
  return { name };
}

/** Spans that touch (`2,3` and `4,5`) are one stretch of lines to cut out. */
function stretches(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const span of spans) {
    const last = out[out.length - 1];
    if (last && span.start <= last.end + 1) {
      out[out.length - 1] = {
        start: last.start,
        end: Math.max(last.end, span.end),
      };
    } else out.push(span);
  }
  return out;
}

/** The range that removes lines `start`..`end`, with the line break that goes with them. */
function lineRange(ctx: ExContext, { start, end }: Span): Range {
  const last = ctx.buffer.getLineCount();
  if (end < last) {
    return {
      startLineNumber: start,
      startColumn: 1,
      endLineNumber: end + 1,
      endColumn: 1,
    };
  }
  if (start > 1) {
    return {
      startLineNumber: start - 1,
      startColumn: ctx.buffer.getLineMaxColumn(start - 1),
      endLineNumber: end,
      endColumn: ctx.buffer.getLineMaxColumn(end),
    };
  }
  return {
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: end,
    endColumn: ctx.buffer.getLineMaxColumn(end),
  };
}

/** The index of the span the primary cursor is in, else the first. */
function primarySpan(ctx: ExContext, spans: readonly Span[]): number {
  const line = ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber;
  const found = spans.findIndex((s) => line >= s.start && line <= s.end);
  return Math.max(found, 0);
}

/** A message for a command that touched more than 'report' (2) lines. */
function report(ctx: ExContext, count: number, text: string): void {
  if (count > 2) ctx.message(`${String(count)} ${text}`);
}

// ---- :d :y -----------------------------------------------------------------------

export const del = defineEx({
  name: "delete",
  title: "行を削除する",
  abbrev: "d",
  range: true,
  bar: true,
  args: "none",
  register: true,
  count: true,
  run(ctx, command) {
    const register = writableRegister(ctx, command);
    if (!register) return;
    const spans = exSpans(ctx, command, ".");
    ctx.registers.delete(register.name, {
      type: "line",
      values: spans.map((s) => linesOf(ctx, s)),
    });
    const groups = stretches(spans);
    for (const group of groups) ctx.edit(lineRange(ctx, group), "");
    // The cursor goes to the line that is now where the lines were, at its
    // first non-blank.
    const total = ctx.buffer.getLineCount();
    let removed = 0;
    const places = spans.map((span) => {
      const line = span.start - removed;
      removed += span.end - span.start + 1;
      return (after: {
        buffer: { getLineCount(): number; getLineContent(n: number): string };
      }) => {
        const at = Math.min(line, after.buffer.getLineCount());
        return {
          lineNumber: at,
          column: firstNonBlank(after.buffer.getLineContent(at)),
        };
      };
    });
    ctx.placeCursors(places, primarySpan(ctx, spans));
    report(
      ctx,
      spans.reduce((n, s) => n + s.end - s.start + 1, 0),
      total === 0 ? "" : "行削除しました",
    );
  },
});

export const yank = defineEx({
  name: "yank",
  title: "行をレジスタにコピーする",
  abbrev: "y",
  range: true,
  bar: true,
  args: "none",
  register: true,
  count: true,
  run(ctx, command) {
    const register = writableRegister(ctx, command);
    if (!register) return;
    const spans = exSpans(ctx, command, ".");
    ctx.registers.yank(register.name, {
      type: "line",
      values: spans.map((s) => linesOf(ctx, s)),
    });
    report(
      ctx,
      spans.reduce((n, s) => n + s.end - s.start + 1, 0),
      "行ヤンクしました",
    );
  },
});

// ---- :m :t :co -------------------------------------------------------------------

/** The lines after which each span goes: the address typed, resolved like a range. */
function destinations(
  ctx: ExContext,
  entry: ExEntry,
  address: string,
): number[] | undefined {
  // Only the address is read: no command's name is looked for after it.
  const stub = { ex: () => undefined, exMatches: () => [] };
  const parsed = parseExCommand(
    address,
    stub as unknown as Parameters<typeof parseExCommand>[1],
  );
  const range = parsed.range;
  if (parsed.error !== undefined || !range || range.addresses.length !== 1) {
    ctx.error("E14: 行の指定が正しくありません");
    return undefined;
  }
  const resolved = resolveCommand(ctx, { ...parsed, entry });
  if ("error" in resolved) {
    ctx.error(resolved.error);
    return undefined;
  }
  return (resolved.spans ?? []).map((s) => s.end);
}

function copyOrMove(ctx: ExContext, command: ExCommand, move: boolean): void {
  const address = command.args.trim();
  if (address === "") {
    ctx.error("E14: 行の指定が正しくありません");
    return;
  }
  const spans = exSpans(ctx, command, ".");
  const dests = destinations(ctx, move ? moveEntry : copyEntry, address);
  if (!dests) return;
  let to: number[];
  if (dests.length === spans.length) to = dests;
  else if (dests.length === 1) to = spans.map(() => dests[0]);
  else if (spans.length === 1 && !move) to = spans.flatMap(() => dests);
  else {
    ctx.error("E14: 行の指定が正しくありません");
    return;
  }
  const pairs: { span: Span; dest: number }[] =
    spans.length === 1 && to.length > 1
      ? to.map((dest) => ({ span: spans[0], dest }))
      : spans.map((span, i) => ({ span, dest: to[i] }));
  const groups = stretches(spans);
  if (move) {
    for (const { dest } of pairs) {
      if (groups.some((g) => dest >= g.start && dest < g.end)) {
        ctx.error("E134: 行を移動する範囲の中には移動できません");
        return;
      }
    }
  }
  const last = ctx.buffer.getLineCount();
  // The text goes before line dest+1, or after the last line.
  const inserted = pairs.map(({ span, dest }) => {
    const noop = move && (dest === span.start - 1 || dest === span.end);
    if (noop) return undefined;
    const text = linesOf(ctx, span).join("\n");
    if (dest < last) {
      return ctx.edit(
        {
          startLineNumber: dest + 1,
          startColumn: 1,
          endLineNumber: dest + 1,
          endColumn: 1,
        },
        `${text}\n`,
      );
    }
    const end = ctx.buffer.getLineMaxColumn(last);
    return ctx.edit(
      {
        startLineNumber: last,
        startColumn: end,
        endLineNumber: last,
        endColumn: end,
      },
      `\n${text}`,
    );
  });
  if (move) {
    // Only what was moved is cut out; a span moved next to itself stays.
    const moved = pairs
      .filter((_, i) => inserted[i] !== undefined)
      .map((p) => p.span)
      .sort((a, b) => a.start - b.start);
    for (const group of stretches(moved)) ctx.edit(lineRange(ctx, group), "");
  }
  const wantX = ctx.cursors.cursors[ctx.cursors.primary].wantX;
  const places = pairs.map(({ span, dest }, i) => {
    const edit = inserted[i];
    return (after: {
      rangeOf(e: { index: number }): Range;
      map(p: Pos): Pos;
    }) => {
      let line: number;
      if (edit) {
        const range = after.rangeOf(edit);
        line = dest < last ? range.endLineNumber - 1 : range.endLineNumber;
      } else {
        line = after.map({ lineNumber: span.end, column: 1 }).lineNumber;
      }
      return { lineNumber: line, x: wantX };
    };
  });
  ctx.placeCursors(
    places,
    primarySpan(
      ctx,
      pairs.map((p) => p.span),
    ),
  );
  const lines = pairs.reduce((n, p) => n + p.span.end - p.span.start + 1, 0);
  report(ctx, lines, move ? "行移動しました" : "行追加しました");
}

const moveEntry: ExEntry = defineEx({
  name: "move",
  title: "行を指定した行の下に移動する",
  abbrev: "m",
  range: true,
  zero: true,
  bar: true,
  args: "required",
  run: (ctx, command) => copyOrMove(ctx, command, true),
});

const copyEntry: ExEntry = defineEx({
  name: "copy",
  title: "行を指定した行の下に複製する",
  abbrev: "co",
  range: true,
  zero: true,
  bar: true,
  args: "required",
  run: (ctx, command) => copyOrMove(ctx, command, false),
});

export const move = moveEntry;
export const copy = copyEntry;

/** `:t` is `:copy` under its other name. */
export const copyT = defineEx({
  name: "t",
  title: "行を指定した行の下に複製する（:copy と同じ）",
  range: true,
  zero: true,
  bar: true,
  args: "required",
  run: (ctx, command) => copyOrMove(ctx, command, false),
});

// ---- :j --------------------------------------------------------------------------

export const join = defineEx({
  name: "join",
  title: "行を連結する",
  abbrev: "j",
  range: true,
  bar: true,
  bang: true,
  args: "none",
  count: true,
  run(ctx, command) {
    const spans = exSpans(ctx, command, ".");
    const last = ctx.buffer.getLineCount();
    // A single line is joined with the next, as Vim's `:j` and `:3j`; the
    // last line has none.
    const runs: Span[] = [];
    for (const span of spans) {
      const end = span.end === span.start ? span.end + 1 : span.end;
      if (end > last) continue;
      const before = runs[runs.length - 1];
      if (before && span.start <= before.end) {
        runs[runs.length - 1] = {
          start: before.start,
          end: Math.max(before.end, end),
        };
      } else runs.push({ start: span.start, end });
    }
    if (runs.length === 0) {
      ctx.fail();
      return;
    }
    const rules = joinRules(formatSettings(ctx), !command.bang);
    for (const run of runs) {
      let joined = ctx.buffer.getLineContent(run.start);
      for (let line = run.start; line < run.end; line++) {
        const next = ctx.buffer.getLineContent(line + 1);
        const { drop, separator } = joinStep(
          joined,
          ctx.buffer.getLineContent(line),
          next,
          rules,
        );
        ctx.edit(
          {
            startLineNumber: line,
            startColumn: ctx.buffer.getLineMaxColumn(line),
            endLineNumber: line + 1,
            endColumn: drop + 1,
          },
          separator,
        );
        joined += separator + next.slice(drop);
      }
    }
    let removed = 0;
    ctx.placeCursors(
      runs.map((run) => {
        const line = run.start - removed;
        removed += run.end - run.start;
        return (after) => ({
          lineNumber: line,
          column: firstNonBlank(after.buffer.getLineContent(line)),
        });
      }),
      primarySpan(ctx, runs),
    );
  },
});

// ---- :> :< -----------------------------------------------------------------------

/** The whitespace of `width` cells from column 0 (`editor.insert_spaces`, `editor.tab_width`). */
function whitespace(ctx: ExContext, width: number): string {
  if (width <= 0) return "";
  if (ctx.option(expandtab)) return " ".repeat(width);
  const size = ctx.option(tabstop);
  return "\t".repeat(Math.floor(width / size)) + " ".repeat(width % size);
}

/** Set a line's indent to `width` cells; no edit when it is already that. */
function setIndent(ctx: ExContext, line: number, width: number): void {
  const text = ctx.buffer.getLineContent(line);
  const indent = indentOf(text);
  const next = whitespace(ctx, Math.max(0, width));
  if (next === indent) return;
  ctx.edit(
    {
      startLineNumber: line,
      startColumn: 1,
      endLineNumber: line,
      endColumn: indent.length + 1,
    },
    next,
  );
}

function shift(ctx: ExContext, command: ExCommand, sign: 1 | -1): void {
  // `:>>>` shifts three times; `:> 3` is a count of lines, taken here when
  // it follows the `>`s (it is only read by the parser right after the name).
  const match = /^([<>]*)\s*(\d+)?\s*$/u.exec(command.args);
  const mark = sign > 0 ? ">" : "<";
  if (!match || match[1].replaceAll(mark, "") !== "") {
    ctx.error(`E488: 余分な文字があります: ${command.args.trim()}`);
    return;
  }
  const times = 1 + match[1].length;
  let spans = exSpans(ctx, command, ".");
  if (match[2] !== undefined) {
    const n = Number(match[2]);
    if (n === 0) {
      ctx.error("E939: 回数には正の数を指定してください");
      return;
    }
    const total = ctx.buffer.getLineCount();
    spans = spans.map((s) => ({
      start: s.end,
      end: Math.min(s.end + n - 1, total),
    }));
  }
  const size = ctx.option(tabstop);
  const delta = sign * ctx.option(shiftwidth) * times;
  let count = 0;
  for (const span of spans) {
    for (let l = span.start; l <= span.end; l++) {
      count++;
      const text = ctx.buffer.getLineContent(l);
      // an empty line stays empty
      if (text === "") continue;
      const indent = indentOf(text);
      setIndent(ctx, l, vcolOf(indent, indent.length, size) + delta);
    }
  }
  // The cursor goes to the last line, keeping its column.
  const wantX = ctx.cursors.cursors[ctx.cursors.primary].wantX;
  ctx.placeCursors(
    spans.map((s) => ({ lineNumber: s.end, x: wantX })),
    primarySpan(ctx, spans),
  );
  if (count > 2) {
    ctx.message(
      `${String(count)} 行を ${mark} で ${String(times)} 回処理しました`,
    );
  }
}

export const shiftRight = defineEx({
  name: ">",
  title: "行のインデントを増やす",
  range: true,
  bar: true,
  args: "raw",
  count: true,
  run: (ctx, command) => shift(ctx, command, 1),
});

export const shiftLeft = defineEx({
  name: "<",
  title: "行のインデントを減らす",
  range: true,
  bar: true,
  args: "raw",
  count: true,
  run: (ctx, command) => shift(ctx, command, -1),
});

// ---- :pu -------------------------------------------------------------------------

export const put = defineEx({
  name: "put",
  title: "レジスタの中身を行の下に貼り付ける",
  abbrev: "pu",
  range: true,
  zero: true,
  bang: true,
  bar: true,
  args: "none",
  register: true,
  run(ctx, command) {
    const name = command.register;
    if (name !== undefined && !ctx.registers.isValid(name)) {
      ctx.error(`E354: レジスタ名が正しくありません: '${name}'`);
      return;
    }
    const value = ctx.registers.get(name);
    if (!value) {
      ctx.error(`E353: レジスタ ${name ?? '"'} には何もありません`);
      return;
    }
    const spans = exSpans(ctx, command, ".");
    const each = ctx.registers.forPut(value, spans.length);
    const last = ctx.buffer.getLineCount();
    let total = 0;
    const edits = spans.map((span, i) => {
      // below line `span.end` (`:0put` and `:put!` on line 1: above the first)
      const lines = each[i].values[0];
      total += lines.length;
      const text = lines.join("\n");
      const above = command.bang && span.end >= 1;
      const before = above ? span.end : span.end + 1;
      if (before <= last) {
        return {
          above: true,
          edit: ctx.edit(
            {
              startLineNumber: before,
              startColumn: 1,
              endLineNumber: before,
              endColumn: 1,
            },
            `${text}\n`,
          ),
        };
      }
      const end = ctx.buffer.getLineMaxColumn(last);
      return {
        above: false,
        edit: ctx.edit(
          {
            startLineNumber: last,
            startColumn: end,
            endLineNumber: last,
            endColumn: end,
          },
          `\n${text}`,
        ),
      };
    });
    ctx.placeCursors(
      edits.map(({ above, edit }) => (after) => {
        const range = after.rangeOf(edit);
        const line = above ? range.endLineNumber - 1 : range.endLineNumber;
        return {
          lineNumber: line,
          column: firstNonBlank(after.buffer.getLineContent(line)),
        };
      }),
      primarySpan(ctx, spans),
    );
    report(ctx, total, "行追加しました");
  },
});

// ---- :normal ---------------------------------------------------------------------

/** The keys of `:normal`'s argument: Vim notation, raw control characters as the keys they are. */
function keysOfArgs(text: string): Key[] {
  return parseKeys(
    text
      .replaceAll("\x1b", "<Esc>")
      .replaceAll("\r", "<CR>")
      .replaceAll("\n", "<CR>")
      .replaceAll("\t", "<Tab>"),
  );
}

export const normal = defineEx({
  name: "normal",
  title: "各行でノーマルモードのキーを実行する",
  abbrev: "norm",
  range: true,
  bang: true,
  args: "required",
  run(ctx, command) {
    let keys: Key[];
    try {
      keys = keysOfArgs(command.args);
    } catch (e) {
      ctx.error(e instanceof Error ? e.message : String(e));
      return;
    }
    // A command not finished when the keys end is left, as if <Esc> was typed.
    const run = () => ctx.feedKeys([...keys, "<Esc>"], { oneUndoStep: true });
    if (!command.spans) {
      if (!run()) ctx.fail();
      return;
    }
    // Each line of the range, numbered once, not followed through what the keys do.
    const lines: number[] = [];
    for (const span of command.spans) {
      for (let l = span.start; l <= span.end; l++) lines.push(l);
    }
    for (const line of lines) {
      if (line > ctx.buffer.getLineCount()) break;
      ctx.placeCursors([{ lineNumber: line, column: 1 }], 0);
      if (!run()) {
        ctx.fail();
        return;
      }
    }
  },
});

// ---- :sort -----------------------------------------------------------------------

type NumberKind = "n" | "f" | "x" | "o" | "b";

interface SortOptions {
  readonly ignoreCase: boolean;
  readonly unique: boolean;
  readonly number: NumberKind | undefined;
  readonly useMatch: boolean;
  readonly pattern: string | undefined;
}

const NUMBER_PATTERNS: Record<NumberKind, RegExp> = {
  n: /-?\d+/u,
  f: /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/u,
  x: /-?(?:0[xX])?[0-9a-fA-F]+/u,
  o: /-?[0-7]+/u,
  b: /-?[01]+/u,
};

const RADIX: Record<NumberKind, number> = { n: 10, f: 10, x: 16, o: 8, b: 2 };

/** The flags and pattern of `:sort`'s argument, or an error. */
function parseSortArgs(args: string): SortOptions | string {
  let ignoreCase = false;
  let unique = false;
  let useMatch = false;
  let number: NumberKind | undefined;
  let pattern: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === " " || c === "\t") continue;
    if (c === "i") ignoreCase = true;
    else if (c === "l") continue;
    else if (c === "u") unique = true;
    else if (c === "r") useMatch = true;
    else if (c === "n" || c === "f" || c === "x" || c === "o" || c === "b") {
      if (number !== undefined && number !== c) {
        return "E474: 引数が正しくありません";
      }
      number = c;
    } else if (!/[A-Za-z0-9"|]/u.test(c)) {
      // a pattern between two of `c`
      let end = i + 1;
      let text = "";
      while (end < args.length && args[end] !== c) {
        if (args[end] === "\\" && end + 1 < args.length) {
          if (args[end + 1] !== c) text += "\\";
          text += args[end + 1];
          end += 2;
          continue;
        }
        text += args[end];
        end++;
      }
      if (end >= args.length) return "E474: 引数が正しくありません";
      pattern = text;
      i = end;
    } else return `E474: 引数が正しくありません: ${args.slice(i)}`;
  }
  return { ignoreCase, unique, number, useMatch, pattern };
}

interface SortLine {
  readonly text: string;
  readonly index: number;
  /** What it is sorted by: its text, or its number (`undefined`: it has none). */
  readonly key: string;
  readonly value: number | undefined;
  /** The pattern was used and it did not match. */
  readonly unmatched: boolean;
}

export const sort = defineEx({
  name: "sort",
  title: "行を並べ替える",
  abbrev: "sor",
  range: true,
  bang: true,
  args: "raw",
  run(ctx, command) {
    const options = parseSortArgs(command.args);
    if (typeof options === "string") {
      ctx.error(options);
      return;
    }
    let regex: RegExp | undefined;
    if (options.pattern !== undefined) {
      let pattern = options.pattern;
      if (pattern === "") {
        const previous = ctx.get(lastSearch)?.pattern;
        if (previous === undefined) {
          ctx.error("E35: 以前の検索パターンがありません");
          return;
        }
        pattern = previous;
      }
      const invalid = regexError(pattern);
      if (invalid !== undefined) {
        ctx.error(
          `E383: 検索パターンが正しくありません: ${pattern} (${invalid})`,
        );
        return;
      }
      const matchCase = patternMatchCase(
        pattern,
        ctx.option(ignorecase),
        ctx.option(smartcase),
      );
      regex = new RegExp(pattern, matchCase ? "u" : "iu");
    }
    const spans = exSpans(ctx, command, "%");
    let removed = 0;
    let first: number | undefined;
    for (const span of spans) {
      const original = linesOf(ctx, span);
      const items: SortLine[] = original.map((text, index) => {
        let key = text;
        let unmatched = false;
        if (regex) {
          const found = regex.exec(text);
          if (!found) unmatched = true;
          else
            key = options.useMatch
              ? found[0]
              : text.slice(found.index + found[0].length);
        }
        let value: number | undefined;
        if (options.number && !unmatched) {
          const number = NUMBER_PATTERNS[options.number].exec(key);
          if (number) {
            const digits = number[0]
              .replace(/^[-+]/u, "")
              .replace(/^0[xX]/u, "");
            const negative = number[0].startsWith("-");
            const parsed =
              options.number === "f"
                ? Number(number[0])
                : parseInt(digits, RADIX[options.number]) * (negative ? -1 : 1);
            value = Number.isNaN(parsed) ? undefined : parsed;
          }
        }
        return { text, index, key, value, unmatched };
      });
      const fold = (s: string) => (options.ignoreCase ? s.toLowerCase() : s);
      const compare = (a: SortLine, b: SortLine): number => {
        let result: number;
        if (options.number) {
          if (a.value === undefined || b.value === undefined) {
            result =
              a.value === undefined && b.value === undefined
                ? 0
                : a.value === undefined
                  ? -1
                  : 1;
          } else result = a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
        } else {
          const x = fold(a.key);
          const y = fold(b.key);
          result = x < y ? -1 : x > y ? 1 : 0;
        }
        return result || a.index - b.index;
      };
      const unmatched = items.filter((i) => i.unmatched);
      let sorted = items.filter((i) => !i.unmatched).sort(compare);
      if (command.bang) {
        sorted = sorted.reverse();
        unmatched.reverse();
      }
      let ordered = command.bang
        ? [...sorted, ...unmatched]
        : [...unmatched, ...sorted];
      if (options.unique) {
        ordered = ordered.filter(
          (item, i) => i === 0 || fold(item.text) !== fold(ordered[i - 1].text),
        );
      }
      // `u` compares with the line before it that was kept
      if (options.unique) {
        const kept: SortLine[] = [];
        for (const item of ordered) {
          const before = kept[kept.length - 1];
          if (!before || fold(item.text) !== fold(before.text)) kept.push(item);
        }
        ordered = kept;
      }
      removed += original.length - ordered.length;
      first ??= span.start;
      const next = ordered.map((i) => i.text);
      if (next.join("\n") === original.join("\n")) continue;
      ctx.edit(
        {
          startLineNumber: span.start,
          startColumn: 1,
          endLineNumber: span.end,
          endColumn: ctx.buffer.getLineMaxColumn(span.end),
        },
        next.join("\n"),
      );
    }
    ctx.placeCursors(
      spans.map((span) => (after) => ({
        lineNumber: span.start,
        column: firstNonBlank(after.buffer.getLineContent(span.start)),
      })),
      primarySpan(ctx, spans),
    );
    report(ctx, removed, "行削除しました");
  },
});

// ---- :retab ----------------------------------------------------------------------

export const retab = defineEx({
  name: "retab",
  title: "タブとスペースの並びを今のタブ設定で直す",
  abbrev: "ret",
  range: true,
  bang: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    const arg = command.args.trim();
    const size = ctx.option(tabstop);
    let next = size;
    if (arg !== "") {
      if (!/^\d+$/u.test(arg)) {
        ctx.error(`E474: 引数が正しくありません: ${arg}`);
        return;
      }
      next = Number(arg);
      if (next === 0) next = size;
    }
    if (next !== size) {
      // `:retab N` also sets `editor.tab_width` to N: no command can set an option yet.
      ctx.error(
        "E474: 新しい editor.tab_width で :retab するには先に :set editor.tab_width が必要です",
      );
      return;
    }
    const noTabs = ctx.option(expandtab);
    for (const span of exSpans(ctx, command, "%")) {
      for (let l = span.start; l <= span.end; l++) {
        const text = ctx.buffer.getLineContent(l);
        let out = "";
        let from = 0;
        const white = /[ \t]+/gu;
        for (let m = white.exec(text); m; m = white.exec(text)) {
          const run = m[0];
          const wide = run.includes("\t") || (command.bang && run.length > 1);
          if (!wide) continue;
          const start = vcolOf(text, m.index, size);
          const cells = vcolOf(text, m.index + run.length, size) - start;
          let spaces = cells;
          let tabs = 0;
          if (!noTabs) {
            const first = next - (start % next);
            if (spaces >= first) {
              spaces -= first;
              tabs++;
            }
            tabs += Math.floor(spaces / next);
            spaces -= Math.floor(spaces / next) * next;
          }
          out +=
            text.slice(from, m.index) + "\t".repeat(tabs) + " ".repeat(spaces);
          from = m.index + run.length;
        }
        out += text.slice(from);
        if (out === text) continue;
        ctx.edit(
          {
            startLineNumber: l,
            startColumn: 1,
            endLineNumber: l,
            endColumn: text.length + 1,
          },
          out,
        );
      }
    }
  },
});

// ---- :le :ri :ce -----------------------------------------------------------------

/** The cells of a line's text after its indent, trailing blanks left out. */
function textCells(ctx: ExContext, text: string): number {
  const indent = indentOf(text);
  const body = text.slice(indent.length).replace(/[ \t]+$/u, "");
  if (body === "") return 0;
  return (
    vcolOf(text, indent.length + body.length, ctx.option(tabstop)) -
    vcolOf(text, indent.length, ctx.option(tabstop))
  );
}

function align(
  ctx: ExContext,
  command: ExCommand,
  how: "left" | "right" | "center",
): void {
  const arg = command.args.trim();
  if (arg !== "" && !/^\d+$/u.test(arg)) {
    ctx.error(`E474: 引数が正しくありません: ${arg}`);
    return;
  }
  const number = arg === "" ? undefined : Number(arg);
  let width = number ?? 0;
  if (how !== "left" && number === undefined) {
    width = ctx.option(textwidth);
  }
  if (how !== "left" && width <= 0) width = 80;
  const spans = exSpans(ctx, command, ".");
  for (const span of spans) {
    for (let l = span.start; l <= span.end; l++) {
      const text = ctx.buffer.getLineContent(l);
      if (how === "left") {
        setIndent(ctx, l, number ?? 0);
        continue;
      }
      const cells = textCells(ctx, text);
      // a blank line stays as it is
      if (cells <= 0) continue;
      setIndent(
        ctx,
        l,
        how === "center" ? Math.floor((width - cells) / 2) : width - cells,
      );
    }
  }
  // The cursors stay on their lines, at the first non-blank.
  const { cursors, primary } = ctx.cursors;
  ctx.placeCursors(
    cursors.map((c) => (after) => ({
      lineNumber: c.head.lineNumber,
      column: firstNonBlank(after.buffer.getLineContent(c.head.lineNumber)),
    })),
    primary,
  );
}

export const left = defineEx({
  name: "left",
  title: "行を左寄せにする",
  abbrev: "le",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "left"),
});

export const right = defineEx({
  name: "right",
  title: "行を右寄せにする",
  abbrev: "ri",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "right"),
});

export const center = defineEx({
  name: "center",
  title: "行を中央寄せにする",
  abbrev: "ce",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "center"),
});
