/**
 * Ex commands on lines (`:help :d`, `:help :m` ...): `:{n}`, `:d :y :m :t
 * :co :j :> :< :pu :norm :sort :ret :le :ri :ce` (`:undo :redo :ma :k :@` and the lists are `info.ts`'s).
 *
 * A range typed is one span (or the spans `ex/dispatch.ts` makes of it);
 * without one each command has its default, `.` (every cursor's line) or
 * `%` (the whole buffer). Every command runs once with all its spans, so an
 * ex line is one undo step however many cursors there are.
 */

import { byCodeUnit } from "../../../../model/nameOrder";
import { valueToPut } from "../../actions/put";
import { lineWithin } from "../../buffer";
import { parseAddress } from "../parse";
import { keysOfText } from "../../keys";
import {
  wholeLines,
  linesIn,
  fromEnds,
  type LineSpan,
  mergeSharing,
  mergeTouching,
} from "../../lineSpans";
import { LineReader, mayDelimit } from "../../../../model/lineHead";
import {
  vimError,
  coded,
  uncoded,
  type EditorError,
} from "../../../../model/vimErrors";
import { failureText } from "../../../../model/failure";
import type { ExCommand, ExContext, AfterEdits, EditRef } from "../../context";
import { joinRuns } from "../../actions/join";
import { onEachLine } from "../../eachLine";
import { setIndent, shiftLines } from "../../indents";
import { expandtab, shiftwidth, tabstop } from "../../options/indent";
import { onLine, startOfLine } from "../../options/startofline";
import { textwidth } from "../../options/textwidth";
import { indentOfCells } from "../../textFormat";
import { defineEx, defineExAs, type ExEntry } from "../../registry";
import { compiled, patternOf, casedFor, type Pattern } from "../../search";
import {
  vcolOf,
  indentOf,
  withoutIndent,
  withoutTrailingBlanks,
  isBlank,
} from "../../text";
import { primaryOf, type Key } from "../../types";
import { exSpans, primarySpan, resolveCommand } from "../dispatch";
import {
  firstNonBlankOf,
  linesBetween,
  insertLines,
  replaceLines,
} from "../../targets";

/** The whole lines of `spans` as a register holds them, one value for each. */
function linesOfSpans(ctx: ExContext, spans: readonly LineSpan[]) {
  return {
    type: "line" as const,
    values: spans.map((s) => linesBetween(ctx.buffer, s)),
  };
}

/** `:{n}`: a line that is only a range goes to its last line (`startOfLine`). */
export const gotoLine = defineEx({
  name: "",
  title: "その行に移動する",
  english: "Go to that line",
  range: true,
  run(ctx, command) {
    const spans = command.spans ?? [];
    const last = spans[spans.length - 1]?.end ?? 1;
    const line = lineWithin(ctx.buffer, last);
    ctx.markJump();
    ctx.placeCursors([onLine(ctx, ctx.cursors.primary, line)], 0);
  },
});

// ---- helpers ---------------------------------------------------------------------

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
    ctx.registers.delete(register.name, linesOfSpans(ctx, spans));
    const groups = mergeTouching(spans);
    for (const group of groups) replaceLines(ctx, group, []);
    // The cursor goes to the line that is now where the lines were, at its
    // first non-blank.
    let removed = 0;
    const places = spans.map((span) => {
      const line = span.start - removed;
      removed += span.end - span.start + 1;
      return (after: AfterEdits) =>
        firstNonBlankOf(after.buffer, lineWithin(after.buffer, line));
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
    ctx.registers.yank(register.name, linesOfSpans(ctx, spans));
    ctx.markChanged(
      spans.map(({ start, end }) => ({
        type: "line",
        lines: { start, end },
      })),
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
  // a wide blank after an address is nothing
  const parsed = parseAddress(address.trimEnd());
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

/** The last of the lines `edit` put in, before a line of the text or after its last. */
function lastPut(after: AfterEdits, edit: EditRef, before: boolean): number {
  const { endLineNumber } = after.rangeOf(edit);
  return before ? endLineNumber - 1 : endLineNumber;
}

function copyOrMove(ctx: ExContext, command: ExCommand, moves: boolean): void {
  const address = command.args;
  if (address === "") {
    ctx.error(vimError.lineRange);
    return;
  }
  const spans = exSpans(ctx, command, ".");
  const dests = destinations(ctx, moves ? move : copy, address);
  if (!dests) return;
  let to: number[];
  if (dests.length === spans.length) to = dests;
  else if (dests.length === 1) to = spans.map(() => dests[0]);
  else if (spans.length === 1 && !moves) to = spans.flatMap(() => dests);
  else {
    ctx.error(vimError.lineRange);
    return;
  }
  const pairs: { span: LineSpan; dest: number }[] =
    spans.length === 1 && to.length > 1
      ? to.map((dest) => ({ span: spans[0], dest }))
      : spans.map((span, i) => ({ span, dest: to[i] }));
  const groups = mergeTouching(spans);
  if (moves) {
    for (const { dest } of pairs) {
      if (groups.some((g) => dest >= g.start && dest < g.end)) {
        ctx.error(coded("E134", "行を移動する範囲の中には移動できません"));
        return;
      }
    }
  }
  const last = ctx.buffer.getLineCount();
  // The text goes before line dest+1, or after the last line.
  const inserted = pairs.map(({ span, dest }) => {
    const noop = moves && (dest === span.start - 1 || dest === span.end);
    if (noop) return undefined;
    return insertLines(ctx, dest + 1, linesBetween(ctx.buffer, span));
  });
  if (moves) {
    // The lines moved are what changed, not the ones that closed up.
    ctx.markChanged((after) =>
      inserted.flatMap((edit, i) => {
        if (edit === undefined) return [];
        const { start, end } = pairs[i].span;
        const endLine = lastPut(after, edit, pairs[i].dest < last);
        return [
          {
            type: "line" as const,
            lines: { start: endLine - (end - start), end: endLine },
          },
        ];
      }),
    );
    // Only what was moved is cut out; a span moved next to itself stays.
    const moved = pairs
      .filter((_, i) => inserted[i] !== undefined)
      .map((p) => p.span)
      .sort((a, b) => a.start - b.start);
    for (const group of mergeTouching(moved)) replaceLines(ctx, group, []);
  }
  const x = startOfLine(ctx, primaryOf(ctx.cursors));
  const places = pairs.map(({ span, dest }, i) => {
    const edit = inserted[i];
    return (after: AfterEdits) => {
      const line = edit
        ? lastPut(after, edit, dest < last)
        : after.map({ lineNumber: span.end, column: 1 }).lineNumber;
      return { lineNumber: line, x };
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

export const move: ExEntry = defineEx({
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

export const copy: ExEntry = defineEx({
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

/** `:t` is `:copy` under its other name. */
export const copyT = defineExAs(copy, "t");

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
    // A single line is joined with the next, as Vim's `:j` and `:3j`, but not
    // one typed as a range (`:3,3j`); the last line has none.
    const runs = mergeSharing(
      spans.flatMap(({ start, end }) => {
        if (end > start) return [{ start, end }];
        const alone = command.fromTo === true || end === last;
        return alone ? [] : [{ start, end: end + 1 }];
      }),
    );
    if (runs.length === 0) {
      const { wantX } = primaryOf(ctx.cursors);
      ctx.placeCursors(
        spans.map(({ start }) => ({ lineNumber: start, x: wantX })),
        primarySpan(ctx, spans),
      );
      if (command.fromTo !== true) ctx.fail();
      return;
    }
    joinRuns(ctx, runs, !command.bang);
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
  const match = /^([<>]*)[ \t]*(\d+)?$/u.exec(command.args);
  const mark = sign > 0 ? ">" : "<";
  if (!match || match[1].replaceAll(mark, "") !== "") {
    ctx.error(vimError.trailing(command.args));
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
  const changed = shiftLines(ctx, linesIn(spans), delta);
  // The cursor goes to the last line, at its first non-blank (`>>` asks
  // `startOfLine`; Neovim's `:>` does not), or as it was with nothing shifted.
  const x = changed
    ? ("nonBlank" as const)
    : startOfLine(ctx, primaryOf(ctx.cursors));
  ctx.placeCursors(
    spans.map(({ end }) => ({ lineNumber: end, x })),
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
    const value = valueToPut(ctx, name);
    if (!value) return;
    const spans = exSpans(ctx, command, ".");
    const each = ctx.registers.forPut(value, spans.length);
    const last = ctx.buffer.getLineCount();
    const edits = spans.map((span, i) => {
      // below line `span.end` (`:0put` and `:put!` on line 1: above the first)
      const above = command.bang && span.end >= 1;
      const before = above ? span.end : span.end + 1;
      return {
        above: before <= last,
        edit: insertLines(ctx, before, each[i].values[0]),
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
  text: true,
  run(ctx, command) {
    let keys: Key[];
    try {
      keys = keysOfText(command.args);
    } catch (e) {
      ctx.error(uncoded(failureText(e)));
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
    onEachLine(ctx, linesIn(command.spans), run);
  },
});

// ---- :sort -----------------------------------------------------------------------

type NumberKind = "n" | "f" | "x" | "o" | "b";

interface SortOptions {
  readonly ignoreCase: boolean;
  readonly unique: boolean;
  readonly number: NumberKind | undefined;
  readonly useMatch: boolean;
  readonly pattern: Pattern | undefined;
}

/** A sign alone is no number (Neovim's `n` reads it as 0): a line `a -` sorts with those without one. */
const NUMBER_PATTERNS: Record<NumberKind, RegExp> = {
  n: /-?\d+/u,
  f: /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/u,
  x: /-?(?:0[xX])?[0-9a-fA-F]+/u,
  o: /-?[0-7]+/u,
  b: /-?[01]+/u,
};

const RADIX: Record<NumberKind, number> = { n: 10, f: 10, x: 16, o: 8, b: 2 };

/** The flags and pattern of `:sort`'s argument, or an error. */
function parseSortArgs(args: string): SortOptions | EditorError {
  let ignoreCase = false;
  let unique = false;
  let useMatch = false;
  let number: NumberKind | undefined;
  let pattern: Pattern | undefined;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (isBlank(c)) continue;
    if (c === "i") ignoreCase = true;
    else if (c === "l") continue;
    else if (c === "u") unique = true;
    else if (c === "r") useMatch = true;
    else if (c === "n" || c === "f" || c === "x" || c === "o" || c === "b") {
      if (number !== undefined && number !== c) {
        return vimError.argument();
      }
      number = c;
    } else if (mayDelimit(c)) {
      // a pattern between two of `c`
      const r = new LineReader(args, i + 1);
      const { text, typed, closed } = r.pattern(c);
      if (!closed) return vimError.argument();
      pattern = { pattern: text, typed };
      i = r.i - 1;
    } else return vimError.argument(args.slice(i));
  }
  return { ignoreCase, unique, number, useMatch, pattern };
}

interface SortLine {
  readonly text: string;
  readonly index: number;
  /** What it is sorted by: its text (none where the pattern does not match), or its number (`undefined`: it has none). */
  readonly key: string;
  readonly value: number | undefined;
}

export const sort = defineEx({
  name: "sort",
  title: "行を並べ替える",
  english: "Sort lines",
  abbreviation: "sor",
  range: true,
  bang: true,
  bar: "afterPattern",
  args: "raw",
  run(ctx, command) {
    const options = parseSortArgs(command.args);
    if ("words" in options) {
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
      regex = compiled(casedFor(ctx, wanted), "first");
    }
    const spans = exSpans(ctx, command, "%");
    // One line is in order already: nothing is done, the cursor stays.
    if (spans.every(({ start, end }) => start === end)) return;
    for (const span of spans) {
      const original = linesBetween(ctx.buffer, span);
      const items: SortLine[] = original.map((text, index) => {
        let key = text;
        if (regex) {
          const found = regex.exec(text);
          if (found === null) key = "";
          else
            key = options.useMatch
              ? found[0]
              : text.slice(found.index + found[0].length);
        }
        let value: number | undefined;
        if (options.number) {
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
        return { text, index, key, value };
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
          result = byCodeUnit(fold(a.key), fold(b.key));
        }
        return result || a.index - b.index;
      };
      let ordered = items.sort(compare);
      if (command.bang) ordered.reverse();
      // `u`: of lines that are the same, one after another, the first.
      if (options.unique) {
        const all = ordered;
        ordered = all.filter(
          (item, i) => i === 0 || fold(item.text) !== fold(all[i - 1].text),
        );
      }
      const next = ordered.map((i) => i.text);
      if (next.join("\n") === original.join("\n")) continue;
      ctx.edit(wholeLines(ctx.buffer, span), next.join("\n"));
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
    const arg = command.args;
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
      // `:retab N` also sets `editor.tab_width` to N; a setting changes here only by `:set`.
      ctx.error(
        coded(
          "E474",
          "新しい editor.tab_width で :retab するには先に :set editor.tab_width が必要です",
        ),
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
        ctx.edit(wholeLines(ctx.buffer, { start: l, end: l }), out);
      }
    }
    // The cursors stay at their screen columns.
    const { cursors, primary } = ctx.cursors;
    ctx.placeCursors(
      cursors.map(({ head, wantX }) => ({
        lineNumber: head.lineNumber,
        x: wantX,
      })),
      primary,
    );
  },
});

// ---- :le :ri :ce -----------------------------------------------------------------

/** The cells of a line's text after its indent, trailing blanks left out. */
function textCells(ctx: ExContext, text: string): number {
  const indent = indentOf(text);
  const body = withoutTrailingBlanks(text.slice(indent.length));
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
  const arg = command.args.trimEnd(); // a wide blank after a number is nothing
  if (arg !== "" && !/^\d+$/u.test(arg)) {
    ctx.error(vimError.argument(arg));
    return;
  }
  const number = arg === "" ? undefined : Number(arg);
  // As Neovim: no width, or 0, is 'textwidth', and 80 where that is 0.
  const width = (number ?? 0) || ctx.option(textwidth) || 80;
  const tabs = ctx.option(tabstop);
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
      if (how === "center") {
        setIndent(ctx, l, Math.floor((width - cells) / 2));
        continue;
      }
      // A tab in the text is as wide as where it stands makes it: the widest
      // indent the text still ends within `width` at.
      const body = withoutTrailingBlanks(withoutIndent(text));
      const fits = (indent: number) =>
        vcolOf(" ".repeat(indent) + body, indent + body.length, tabs) <= width;
      let indent = Math.max(0, width - cells);
      while (indent > 0 && !fits(indent)) indent--;
      while (indent > 0 && fits(indent + 1)) indent++;
      setIndent(ctx, l, indent);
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
