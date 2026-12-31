/**
 * Ex commands on lines (`:help :d`, `:help :m` ...). Every command runs once
 * with all its spans (`ex/dispatch.ts`), so an ex line is one undo step however
 * many cursors there are.
 */

import { ok, refused, type Result } from "../../../../model/result";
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
import type { ExCommand, ExContext, Placement } from "../../context";
import { toLineOf } from "../../change";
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
  isBlankLine,
} from "../../text";
import { primaryOf, type Key } from "../../types";
import {
  exSpans,
  numberArgument,
  ontoInserted,
  primarySpan,
  resolveCommand,
} from "../dispatch";
import { deleteLines, linesBetween, insertLines } from "../../targets";

/** One value for each of `spans`. */
function linesOfSpans(ctx: ExContext, spans: readonly LineSpan[]) {
  return {
    type: "line" as const,
    values: spans.map((s) => linesBetween(ctx.buffer, s)),
  };
}

/** `:{n}`: a line that is only a range. */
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

/**
 * The register a command was given (`name` is `undefined` for none), or the
 * command fails.
 */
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

const ontoFirst = ({ start }: LineSpan) =>
  ({ lineNumber: start, x: "nonBlank" }) as const;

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
    ctx.markJump();
    deleteLines(ctx, spans);
    ctx.placeCursors(spans.map(ontoFirst), primarySpan(ctx, spans));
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
  if (resolved.kind === "refused") {
    ctx.error(resolved.refusal);
    return undefined;
  }
  return (resolved.value.spans ?? []).map((s) => s.end);
}

function copyOrMove(ctx: ExContext, command: ExCommand, moves: boolean): void {
  const address = command.args;
  if (address === "") {
    ctx.error(vimError.lineRange);
    return;
  }
  // Line 0 is a place to go to; as a range it is the first line.
  const spans = exSpans(ctx, command, ".").map(({ start, end }) => ({
    start: Math.max(start, 1),
    end: Math.max(end, 1),
  }));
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
  const inserted = pairs.map(({ span, dest }) => {
    const noop = moves && (dest === span.start - 1 || dest === span.end);
    if (noop) return undefined;
    return insertLines(ctx, dest + 1, linesBetween(ctx.buffer, span));
  });
  if (moves) {
    // The lines moved are what changed, not the ones that closed up.
    ctx.markChanged((after) =>
      inserted.flatMap((edit) =>
        edit === undefined
          ? []
          : [{ type: "line" as const, lines: after.linesOf(edit) }],
      ),
    );
    ctx.carryMarks((after) =>
      pairs.flatMap(({ span }, i) => {
        const edit = inserted[i];
        return edit ? [{ from: span, to: after.linesOf(edit).start }] : [];
      }),
    );
    // Only what was moved is cut out; a span moved next to itself stays.
    const moved = pairs
      .filter((_, i) => inserted[i] !== undefined)
      .map((p) => p.span);
    deleteLines(ctx, moved);
  }
  const x = startOfLine(ctx, primaryOf(ctx.cursors));
  const places = pairs.map(({ span }, i): Placement => {
    const edit = inserted[i];
    return edit
      ? (after) => ({ lineNumber: after.linesOf(edit).end, x })
      : { lineNumber: span.end, x };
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
    // one typed as a range (`:3,3j`, `:3j 1`); the last line has none.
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
    ctx.placeCursors(runs.map(ontoFirst), primarySpan(ctx, runs));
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
  ctx.markJump();
  const changed = shiftLines(ctx, linesIn(spans), delta);
  // The cursor goes to the last line, at its first non-blank (`>>` asks
  // `startOfLine`; Neovim's `:>` leaves it where the last line it shifted has
  // its text), or as it was with nothing shifted.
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
    const edits = spans.map((span, i) => {
      // below line `span.end` (`:0put` and `:put!` on line 1: above the first)
      const above = command.bang && span.end >= 1;
      const before = above ? span.end : span.end + 1;
      return insertLines(ctx, before, each[i].values[0]);
    });
    ontoInserted(ctx, spans, edits);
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

/**
 * What is read as the number: the first in the text, or for `f` what the text
 * begins with. A sign alone is none (Neovim's `n` reads it as 0): a line
 * `a -` sorts with those without one.
 */
const NUMBER_PATTERNS: Record<NumberKind, RegExp> = {
  n: /-?\d+/u,
  f: /^[ \t]*(?:\+[ \t]*)?([-+]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?))/u,
  x: /-?(?:0[xX])?[0-9a-fA-F]+/u,
  o: /-?\d+/u,
  b: /-?[01]+/u,
};

const RADIX = { n: 10, x: 16, o: 8, b: 2 } as const;

/** A number as `f` reads it: a sign, and decimal or hexadecimal digits. */
function floatOf(text: string): number {
  const digits = Number(text.replace(/^[-+]/u, ""));
  return text.startsWith("-") ? -digits : digits;
}

function parseSortArgs(args: string): Result<SortOptions, EditorError> {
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
        return refused(vimError.argument());
      }
      number = c;
    } else if (mayDelimit(c)) {
      const r = new LineReader(args, i + 1);
      const { text, typed, closed } = r.pattern(c);
      if (!closed) return refused(vimError.argument());
      pattern = { pattern: text, typed };
      i = r.i - 1;
    } else return refused(vimError.argument(args.slice(i)));
  }
  return ok({ ignoreCase, unique, number, useMatch, pattern });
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
    const parsed = parseSortArgs(command.args);
    if (parsed.kind === "refused") {
      ctx.error(parsed.refusal);
      return;
    }
    const options = parsed.value;
    let regex: RegExp | undefined;
    if (options.pattern !== undefined) {
      const wanted = patternOf(ctx, options.pattern);
      if (wanted.kind === "refused") {
        ctx.error(wanted.refusal);
        return;
      }
      regex = compiled(casedFor(ctx, wanted.value), "first");
    }
    const spans = exSpans(ctx, command, "%");
    // One line is in order already: nothing is done, the cursor stays.
    if (spans.every(({ start, end }) => start === end)) return;
    const places = spans.map((span): Placement => {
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
          if (options.number === "f") {
            // Text that is no number is 0, as Neovim's; only a blank one has none.
            value = isBlankLine(key) ? undefined : floatOf(number?.[1] ?? "0");
          } else if (number) {
            const digits = number[0]
              .replace(/^[-+]/u, "")
              .replace(/^0[xX]/u, "");
            const negative = number[0].startsWith("-");
            // `9` is no octal digit: 0
            value =
              (parseInt(digits, RADIX[options.number]) || 0) *
              (negative ? -1 : 1);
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
      if (options.unique) {
        const all = ordered;
        ordered = all.filter(
          (item, i) => i === 0 || fold(item.text) !== fold(all[i - 1].text),
        );
      }
      const next = ordered.map((i) => i.text);
      if (next.join("\n") === original.join("\n")) return ontoFirst(span);
      return toLineOf(ctx.edit(wholeLines(ctx.buffer, span), next.join("\n")));
    });
    // A mark stays on its line, whatever text comes to be there.
    ctx.carryMarks((after) =>
      spans.map((span) => ({
        from: span,
        to: after.map({ lineNumber: span.start, column: 1 }, "left").lineNumber,
      })),
    );
    ctx.placeCursors(places, primarySpan(ctx, spans));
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
    const typed = numberArgument(command.args, vimError.argument);
    if (typed.kind === "refused") {
      ctx.error(typed.refusal);
      return;
    }
    const size = ctx.option(tabstop);
    // As Neovim: 0 is no number.
    const next = (typed.value ?? 0) || size;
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

/** Without its indent and trailing blanks. */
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
  const typed = numberArgument(command.args, vimError.argument);
  if (typed.kind === "refused") {
    ctx.error(typed.refusal);
    return;
  }
  const number = typed.value;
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
  const { cursors, primary } = ctx.cursors;
  ctx.placeCursors(
    cursors.map((c) => ({ lineNumber: c.head.lineNumber, x: "nonBlank" })),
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
