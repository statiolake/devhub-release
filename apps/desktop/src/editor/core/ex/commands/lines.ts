/**
 * Ex commands on lines (`:help :d`, `:help :m` ...): `:{n}`, `:d :y :m :t
 * :co :j :> :< :pu :norm :sort :ret :le :ri :ce` (`:undo :redo :ma :k :@` and the lists are `info.ts`'s).
 *
 * A range typed is one span (or the spans `ex/dispatch.ts` makes of it);
 * without one each command has its default, `.` (every cursor's line) or
 * `%` (the whole buffer). Every command runs once with all its spans, so an
 * ex line is one undo step however many cursors there are.
 */

import { keysOfText } from "../../keys";
import {
  fromEnds,
  type LineSpan,
  mergeSharing,
  mergeTouching,
} from "../../lineSpans";
import { LineReader } from "../../../../model/lineHead";
import { vimError } from "../../../../model/vimErrors";
import { failureText } from "../../../../model/failure";
import type { ExCommand, ExContext, Pos, Range } from "../../context";
import { onEachLine } from "../../eachLine";
import { setIndent, shiftLines } from "../../indents";
import { expandtab, shiftwidth, tabstop } from "../../options/indent";
import { textwidth } from "../../options/textwidth";
import { formatSettings } from "../../options/formatoptions";
import { indentOfCells, joinRules, joinStep } from "../../textFormat";
import { ignorecase, smartcase } from "../../options/search";
import { defineEx, type ExEntry } from "../../registry";
import { patternOf, searchMatchCase } from "../../search";
import { vcolOf, indentOf } from "../../text";
import type { Key } from "../../types";
import {
  exSpans,
  primarySpan,
  parseExCommand,
  resolveCommand,
} from "../dispatch";
import { editLines, firstNonBlankOf } from "../../targets";

/** `:{n}`: a line that is only a range goes to its last line, keeping the column ('nostartofline'). */
export const gotoLine = defineEx({
  name: "",
  title: "その行に移動する",
  english: "Go to that line",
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

/** The lines `start`..`end` of the buffer. */
function linesOf(ctx: ExContext, span: LineSpan): string[] {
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
  if (!ctx.registers.isWritable(name)) {
    ctx.error(vimError.registerName(name));
    return undefined;
  }
  return { name };
}

// ---- :d :y -----------------------------------------------------------------------

export const del = defineEx({
  name: "delete",
  title: "行を削除する",
  english: "Delete lines",
  abbreviation: "d",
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
    const groups = mergeTouching(spans);
    for (const group of groups) editLines(ctx, group.start, group.end, []);
    // The cursor goes to the line that is now where the lines were, at its
    // first non-blank.
    let removed = 0;
    const places = spans.map((span) => {
      const line = span.start - removed;
      removed += span.end - span.start + 1;
      return (after: {
        buffer: { getLineCount(): number; getLineContent(n: number): string };
      }) => {
        const at = Math.min(line, after.buffer.getLineCount());
        return firstNonBlankOf(after.buffer, at);
      };
    });
    ctx.placeCursors(places, primarySpan(ctx, spans));
  },
});

export const yank = defineEx({
  name: "yank",
  title: "行をレジスタにコピーする",
  english: "Yank lines into a register",
  abbreviation: "y",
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
    ctx.error(vimError.lineRange);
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
    ctx.error(vimError.lineRange);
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
    ctx.error(vimError.lineRange);
    return;
  }
  const pairs: { span: LineSpan; dest: number }[] =
    spans.length === 1 && to.length > 1
      ? to.map((dest) => ({ span: spans[0], dest }))
      : spans.map((span, i) => ({ span, dest: to[i] }));
  const groups = mergeTouching(spans);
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
    return editLines(ctx, dest + 1, dest, linesOf(ctx, span));
  });
  if (move) {
    // Only what was moved is cut out; a span moved next to itself stays.
    const moved = pairs
      .filter((_, i) => inserted[i] !== undefined)
      .map((p) => p.span)
      .sort((a, b) => a.start - b.start);
    for (const group of mergeTouching(moved))
      editLines(ctx, group.start, group.end, []);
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
}

const moveEntry: ExEntry = defineEx({
  name: "move",
  title: "行を指定した行の下に移動する",
  english: "Move lines below the given line",
  abbreviation: "m",
  range: true,
  zero: true,
  bar: true,
  args: "required",
  run: (ctx, command) => copyOrMove(ctx, command, true),
});

const copyEntry: ExEntry = defineEx({
  name: "copy",
  title: "行を指定した行の下に複製する",
  english: "Copy lines below the given line",
  abbreviation: "co",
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
  english: "Copy lines below the given line (same as :copy)",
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
  english: "Join lines",
  abbreviation: "j",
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
    const runs = mergeSharing(
      spans.flatMap(({ start, end }) => {
        const to = end === start ? end + 1 : end;
        return to > last ? [] : [{ start, end: to }];
      }),
    );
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
        return (after) => firstNonBlankOf(after.buffer, line);
      }),
      primarySpan(ctx, runs),
    );
  },
});

// ---- :> :< -----------------------------------------------------------------------

function shift(ctx: ExContext, command: ExCommand, sign: 1 | -1): void {
  // `:>>>` shifts three times; `:> 3` is a count of lines, taken here when
  // it follows the `>`s (it is only read by the parser right after the name).
  const match = /^([<>]*)\s*(\d+)?\s*$/u.exec(command.args);
  const mark = sign > 0 ? ">" : "<";
  if (!match || match[1].replaceAll(mark, "") !== "") {
    ctx.error(vimError.trailing(command.args.trim()));
    return;
  }
  const times = 1 + match[1].length;
  let spans = exSpans(ctx, command, ".");
  if (match[2] !== undefined) {
    const n = Number(match[2]);
    if (n === 0) {
      ctx.error(vimError.count);
      return;
    }
    spans = fromEnds(spans, n, ctx.buffer.getLineCount());
  }
  const delta = sign * ctx.option(shiftwidth) * times;
  shiftLines(
    ctx,
    spans.flatMap(({ start, end }) =>
      Array.from({ length: end - start + 1 }, (_, i) => start + i),
    ),
    delta,
  );
  // The cursor goes to the last line, keeping its column.
  const wantX = ctx.cursors.cursors[ctx.cursors.primary].wantX;
  ctx.placeCursors(
    spans.map((s) => ({ lineNumber: s.end, x: wantX })),
    primarySpan(ctx, spans),
  );
}

export const shiftRight = defineEx({
  name: ">",
  title: "行のインデントを増やす",
  english: "Increase the lines' indent",
  range: true,
  bar: true,
  args: "raw",
  count: true,
  run: (ctx, command) => shift(ctx, command, 1),
});

export const shiftLeft = defineEx({
  name: "<",
  title: "行のインデントを減らす",
  english: "Decrease the lines' indent",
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
  english: "Put a register's contents below the line",
  abbreviation: "pu",
  range: true,
  zero: true,
  bang: true,
  bar: true,
  args: "none",
  register: true,
  run(ctx, command) {
    const name = command.register;
    if (name !== undefined && !ctx.registers.isValid(name)) {
      ctx.error(vimError.registerName(name));
      return;
    }
    const value = ctx.registers.get(name);
    if (!value) {
      ctx.error(vimError.nothingInRegister(name ?? '"'));
      return;
    }
    const spans = exSpans(ctx, command, ".");
    const each = ctx.registers.forPut(value, spans.length);
    const last = ctx.buffer.getLineCount();
    const edits = spans.map((span, i) => {
      // below line `span.end` (`:0put` and `:put!` on line 1: above the first)
      const above = command.bang && span.end >= 1;
      const before = above ? span.end : span.end + 1;
      return {
        above: before <= last,
        edit: editLines(ctx, before, before - 1, each[i].values[0]),
      };
    });
    ctx.placeCursors(
      edits.map(({ above, edit }) => (after) => {
        const range = after.rangeOf(edit);
        const line = above ? range.endLineNumber - 1 : range.endLineNumber;
        return firstNonBlankOf(after.buffer, line);
      }),
      primarySpan(ctx, spans),
    );
  },
});

// ---- :normal ---------------------------------------------------------------------

export const normal = defineEx({
  name: "normal",
  title: "各行でノーマルモードのキーを実行する",
  english: "Run Normal mode keys on each line",
  abbreviation: "norm",
  range: true,
  bang: true,
  args: "required",
  run(ctx, command) {
    let keys: Key[];
    try {
      keys = keysOfText(command.args);
    } catch (e) {
      ctx.error(failureText(e));
      return;
    }
    // A command not finished when the keys end is left, as if <Esc> was typed.
    // `!`: DevHub's own keys, without the person's bindings.
    const run = () =>
      ctx.feedKeys([...keys, "<Esc>"], {
        oneUndoStep: true,
        noremap: command.bang,
      });
    if (!command.spans) {
      if (!run()) ctx.fail();
      return;
    }
    const lines: number[] = [];
    for (const span of command.spans) {
      for (let l = span.start; l <= span.end; l++) lines.push(l);
    }
    onEachLine(ctx, lines, run);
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
        return vimError.argument();
      }
      number = c;
    } else if (!/[A-Za-z0-9"|]/u.test(c)) {
      // a pattern between two of `c`
      const r = new LineReader(args, i + 1);
      const { text, closed } = r.delimited(c);
      if (!closed) return vimError.argument();
      pattern = text;
      i = r.i - 1;
    } else return vimError.argument(args.slice(i));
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
  english: "Sort lines",
  abbreviation: "sor",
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
      const wanted = patternOf(ctx, options.pattern);
      if ("error" in wanted) {
        ctx.error(wanted.error);
        return;
      }
      const matchCase = searchMatchCase(
        wanted,
        ctx.option(ignorecase),
        ctx.option(smartcase),
      );
      regex = new RegExp(wanted.pattern, matchCase ? "u" : "iu");
    }
    const spans = exSpans(ctx, command, "%");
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
      // `u`: of lines that are the same, one after another, the first.
      if (options.unique) {
        const all = ordered;
        ordered = all.filter(
          (item, i) => i === 0 || fold(item.text) !== fold(all[i - 1].text),
        );
      }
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
      spans.map((span) => (after) => firstNonBlankOf(after.buffer, span.start)),
      primarySpan(ctx, spans),
    );
  },
});

// ---- :retab ----------------------------------------------------------------------

export const retab = defineEx({
  name: "retab",
  title: "タブとスペースの並びを今のタブ設定で直す",
  english: "Redo tabs and spaces by the current tab settings",
  abbreviation: "ret",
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
        ctx.error(vimError.argument(arg));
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
          out +=
            text.slice(from, m.index) +
            indentOfCells(cells, next, noTabs, start);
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
    ctx.error(vimError.argument(arg));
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
    cursors.map(
      (c) => (after) => firstNonBlankOf(after.buffer, c.head.lineNumber),
    ),
    primary,
  );
}

export const left = defineEx({
  name: "left",
  title: "行を左寄せにする",
  english: "Left-align lines",
  abbreviation: "le",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "left"),
});

export const right = defineEx({
  name: "right",
  title: "行を右寄せにする",
  english: "Right-align lines",
  abbreviation: "ri",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "right"),
});

export const center = defineEx({
  name: "center",
  title: "行を中央寄せにする",
  english: "Center lines",
  abbreviation: "ce",
  range: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => align(ctx, command, "center"),
});
