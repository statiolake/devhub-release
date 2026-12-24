/**
 * `:substitute` and its repeats (`:help :s`, `:help :&`, `:help :~`,
 * `:help &`, `:help g&`).
 *
 * Patterns are JavaScript regular expressions (`docs/editor.md` "Search");
 * the replacement is the find widget's: `$1` `$&` `$$`,
 * `\0`..`\9`, `\n` and `\r` (a line break), `\t`, `\\`, and the case
 * operators `\u` `\U` `\l` `\L` `\e` `\E`. Vim's `~` (the previous
 * replacement) is not a replacement syntax here.
 *
 * - Flags `& c e g i I n p # l r`, then a count. `&` keeps the previous
 *   flags, `r` makes `:&` use the last search pattern (`:~`).
 * - The `c` flag asks about each match (`ChangeContext.ask`; `confirmEach`).
 *   Typed only, and it ends its command line (not in `:g`, nor before `|`).
 * - A match belongs to the line it starts on; after a match a global
 *   substitution goes on after it, and stops at the end of the line (so
 *   `s/x*\/-/g` on `abc` gives `-a-b-c`, as Vim's).
 * - The cursor goes to the last substituted line of each span, on its
 *   first non-blank; with 'report' (2) exceeded the count is told.
 * - `:s` makes the pattern the last search pattern too (`n`, `:s//`), and
 *   keeps it with the replacement and flags for `:&` `&` `\&`.
 */

import { range } from "../../types";
import { fromEnds, type LineSpan, mergeSharing } from "../../lineSpans";
import { LineReader, mayDelimit } from "../../../../model/lineHead";
import { vimError } from "../../../../model/vimErrors";
import type { Lines } from "../../buffer";
import type { View } from "../../view";
import { shownLines } from "../../actions/highlight";
import type {
  CommandContext,
  ExCommand,
  ExContext,
  HighlightKind,
  OptionRef,
  OptionValue,
  Pos,
  Range,
} from "../../context";
import { mapPos } from "../../cursors";
import { inccommand } from "../../options/inccommand";
import { defineAction, defineEx, type Registry } from "../../registry";
import {
  JoinedLines,
  lastSearch,
  mayCrossLines,
  matchCaseFor,
  regexError,
  takePattern,
  compiled,
} from "../../search";
import type { TextEdit } from "../../types";
import { exSpans, parseExLine, resolveCommand } from "../dispatch";
import {
  lastSubstitute,
  NO_FLAGS,
  type LastSubstitute,
  type SubstituteFlags,
} from "../lastSubstitute";
import { firstNonBlankOf } from "../../targets";
import { controlsShown } from "../../text";

// ---- parsing the argument --------------------------------------------------------

export interface ParsedSubstitute {
  /** `undefined`: `:s [flags] [count]` repeats the last one. */
  readonly pattern?: string;
  readonly replacement?: string;
  readonly flags: string;
  readonly count?: number;
  /** Where the line ends, for `editor.incremental_command`: in the pattern (no delimiter after it yet), in the replacement, or after it. */
  readonly upTo?: "pattern" | "replacement" | "flags";
  /** What follows the flags and count (E488). */
  readonly trailing?: string;
}

const FLAG_TAIL = /^\s*(&?[cegiInp#lr]*)\s*(\d*)\s*/u;

/** `/{pattern}/{string}/[flags] [count]` with any non-alphanumeric delimiter. */
export function parseSubstitute(args: string): ParsedSubstitute {
  const d = args[0];
  // `&` is a flag (`:s&`), and `\` starts Vim's names of earlier patterns.
  if (!mayDelimit(d) || d === "&" || d === "\\") {
    const m = FLAG_TAIL.exec(args) as RegExpExecArray;
    const trailing = args.slice(m[0].length);
    return {
      flags: m[1],
      count: m[2] === "" ? undefined : Number(m[2]),
      ...(trailing === "" ? {} : { trailing }),
    };
  }
  const r = new LineReader(args, 1);
  const { text: pattern, closed } = r.delimited(d);
  if (!closed) return { pattern, replacement: "", flags: "", upTo: "pattern" };
  const { text: replacement, closed: whole } = r.delimited(d);
  const upTo = whole ? "flags" : "replacement";
  const rest = args.slice(r.i);
  const m = FLAG_TAIL.exec(rest) as RegExpExecArray;
  const trailing = rest.slice(m[0].length);
  return {
    pattern,
    replacement,
    flags: m[1],
    count: m[2] === "" ? undefined : Number(m[2]),
    upTo,
    ...(trailing === "" ? {} : { trailing }),
  };
}

/** The flags typed, on top of `previous` when they start with `&`. */
function readFlags(
  typed: string,
  previous: SubstituteFlags | undefined,
): {
  flags: SubstituteFlags;
  searchPattern: boolean;
} {
  let flags = NO_FLAGS;
  let searchPattern = false;
  let rest = typed;
  if (rest.startsWith("&")) {
    flags = previous ?? NO_FLAGS;
    rest = rest.slice(1);
  }
  for (const c of rest) {
    switch (c) {
      case "c":
        flags = { ...flags, ask: !flags.ask };
        break;
      case "e":
        flags = { ...flags, error: !flags.error };
        break;
      case "g":
        flags = { ...flags, all: !flags.all };
        break;
      case "i":
        flags = { ...flags, ignoreCase: true };
        break;
      case "I":
        flags = { ...flags, ignoreCase: false };
        break;
      case "n":
        flags = { ...flags, count: true };
        break;
      case "p":
        flags = { ...flags, print: true };
        break;
      case "#":
        flags = { ...flags, print: true, number: true };
        break;
      case "l":
        flags = { ...flags, print: true, list: true };
        break;
      case "r":
        searchPattern = true;
        break;
    }
  }
  return { flags, searchPattern };
}

// ---- the replacement string ------------------------------------------------------

type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "group"; readonly n: number; readonly digits: string }
  | { readonly kind: "case"; readonly op: "u" | "U" | "l" | "L" | "E" };

/** A replacement string read into its parts. */
export function parseReplacement(replacement: string): Part[] {
  const parts: Part[] = [];
  let text = "";
  const flush = () => {
    if (text !== "") parts.push({ kind: "text", text });
    text = "";
  };
  for (let i = 0; i < replacement.length; i++) {
    const c = replacement[i];
    const next = replacement[i + 1];
    if (c === "$" && next !== undefined) {
      if (next === "$") {
        text += "$";
        i++;
        continue;
      }
      if (next === "&") {
        flush();
        parts.push({ kind: "group", n: 0, digits: "0" });
        i++;
        continue;
      }
      const digits = /^\d{1,2}/u.exec(replacement.slice(i + 1));
      if (digits) {
        flush();
        parts.push({ kind: "group", n: Number(digits[0]), digits: digits[0] });
        i += digits[0].length;
        continue;
      }
    }
    if (c === "\\" && next !== undefined) {
      i++;
      if (/\d/u.test(next)) {
        flush();
        parts.push({ kind: "group", n: Number(next), digits: next });
      } else if (next === "n" || next === "r") text += "\n";
      else if (next === "t") text += "\t";
      else if (/[uUlLeE]/u.test(next)) {
        flush();
        parts.push({
          kind: "case",
          op: (next === "e" ? "E" : next) as "u" | "U" | "l" | "L" | "E",
        });
      } else text += next;
      continue;
    }
    text += c;
  }
  flush();
  return parts;
}

/** The replacement for one match (`groups[0]` is the match). */
export function expandReplacement(
  parts: readonly Part[],
  groups: readonly (string | undefined)[],
): string {
  let out = "";
  let mode: "U" | "L" | undefined;
  let once: "u" | "l" | undefined;
  const emit = (s: string) => {
    for (const ch of s) {
      let c = ch;
      if (once !== undefined) {
        c = once === "u" ? c.toUpperCase() : c.toLowerCase();
        once = undefined;
      } else if (mode !== undefined) {
        c = mode === "U" ? c.toUpperCase() : c.toLowerCase();
      }
      out += c;
    }
  };
  for (const part of parts) {
    if (part.kind === "text") emit(part.text);
    else if (part.kind === "case") {
      if (part.op === "u" || part.op === "l") once = part.op;
      else if (part.op === "E") {
        mode = undefined;
        once = undefined;
      } else mode = part.op;
    } else if (part.n < groups.length) emit(groups[part.n] ?? "");
    else if (
      part.digits.length === 2 &&
      Number(part.digits[0]) < groups.length
    ) {
      // `$10` with fewer groups: group 1 and a `0`
      emit((groups[Number(part.digits[0])] ?? "") + part.digits[1]);
    } else emit("");
  }
  return out;
}

// ---- finding the matches ---------------------------------------------------------

export interface SubstituteMatch {
  readonly range: Range;
  readonly groups: readonly (string | undefined)[];
}

/**
 * The matches `:s` replaces in `spans`: each starts on a line of a span; with
 * `all` every one of the line, else the first (the next line is the one after
 * where it ends). `pattern` must compile.
 */
export function substituteMatches(
  lines: Lines,
  spans: readonly LineSpan[],
  pattern: string,
  matchCase: boolean,
  all: boolean,
): SubstituteMatch[] {
  // The lines searched: the spans', or for a pattern that may cross a line
  // break (and look behind or past one) the whole buffer.
  if (spans.length === 0) return [];
  const crosses = mayCrossLines(pattern);
  const text = new JoinedLines(
    lines,
    crosses ? 1 : Math.min(...spans.map((span) => span.start)),
    crosses ? lines.getLineCount() : Math.max(...spans.map((span) => span.end)),
  );
  const { value } = text;
  const regex = compiled(pattern, matchCase);
  const out: SubstituteMatch[] = [];
  let consumed = 0;
  for (const span of spans) {
    let from = Math.max(text.startOf(span.start), consumed);
    const stop = text.endOf(span.end);
    while (from <= stop) {
      regex.lastIndex = from;
      const m = regex.exec(value);
      if (!m || m.index > stop) break;
      const end = m.index + m[0].length;
      out.push({
        range: range(text.pos(m.index), text.pos(end)),
        groups: [...m],
      });
      consumed = end;
      if (!all) {
        const next = text.lineAt(end) + 1;
        if (next > text.last) break;
        from = text.startOf(next);
        continue;
      }
      let next = end;
      if (m[0] === "") {
        const code = value.codePointAt(end);
        if (code === undefined) break;
        next = end + (code > 0xffff ? 2 : 1);
      }
      // the end of a line is not searched again (after a match, as Vim's)
      const l = text.lineAt(next);
      if (next === text.endOf(l) && next !== text.startOf(l)) {
        if (l + 1 > text.last) break;
        next = text.startOf(l + 1);
      }
      from = next;
    }
  }
  return out;
}

// ---- running it ---------------------------------------------------------------------

interface Wanted extends LastSubstitute {
  readonly count: number | undefined;
}

/** The text of the lines the last group of edits touched, after them, and where it starts. */
function lastLines(
  ctx: ExContext,
  edits: readonly { range: Range; text: string }[],
): { first: number; lines: string[] } {
  let from = edits.length - 1;
  let startLine = edits[from].range.startLineNumber;
  while (from > 0 && edits[from - 1].range.endLineNumber >= startLine) {
    from--;
    startLine = edits[from].range.startLineNumber;
  }
  const group = edits.slice(from);
  const endLine = group[group.length - 1].range.endLineNumber;
  let delta = 0;
  for (const e of edits.slice(0, from)) {
    delta +=
      e.text.split("\n").length -
      1 -
      (e.range.endLineNumber - e.range.startLineNumber);
  }
  let text = "";
  let at: Pos = { lineNumber: startLine, column: 1 };
  const lineText = (l: number) => ctx.buffer.getLineContent(l);
  const sliceTo = (to: Pos): string => {
    if (at.lineNumber === to.lineNumber) {
      return lineText(at.lineNumber).slice(at.column - 1, to.column - 1);
    }
    let s = lineText(at.lineNumber).slice(at.column - 1);
    for (let l = at.lineNumber + 1; l < to.lineNumber; l++) {
      s += `\n${lineText(l)}`;
    }
    return `${s}\n${lineText(to.lineNumber).slice(0, to.column - 1)}`;
  };
  for (const e of group) {
    text += sliceTo({
      lineNumber: e.range.startLineNumber,
      column: e.range.startColumn,
    });
    text += e.text;
    at = { lineNumber: e.range.endLineNumber, column: e.range.endColumn };
  }
  text += sliceTo({
    lineNumber: endLine,
    column: ctx.buffer.getLineMaxColumn(endLine),
  });
  return { first: startLine + delta, lines: text.split("\n") };
}

/** How many were replaced, told past 'report' (2). */
function sayReplaced(ctx: ExContext, places: number, lines: number): void {
  if (places > 2)
    ctx.message(
      `${String(places)} 箇所置換しました (計 ${String(lines)} 行内)`,
    );
}

/** Whether `:s` matches case: its `i` or `I`, else as a search for its pattern does. */
function matchesCase(
  ctx: Pick<ExContext, "option">,
  flags: SubstituteFlags,
  wanted: { readonly pattern: string; readonly noSmartcase?: boolean },
): boolean {
  return flags.ignoreCase === undefined
    ? matchCaseFor(ctx, wanted)
    : !flags.ignoreCase;
}

function run(ctx: ExContext, command: ExCommand, wanted: Wanted): void {
  const { pattern, replacement, flags } = wanted;
  const matchCase = matchesCase(ctx, flags, wanted);
  let spans = exSpans(ctx, command, ".");
  if (wanted.count !== undefined) {
    const last = ctx.buffer.getLineCount();
    const n = wanted.count;
    spans = mergeSharing(fromEnds(spans, n, last));
  }
  const matches = substituteMatches(
    ctx.buffer,
    spans,
    pattern,
    matchCase,
    flags.all,
  );
  const lineCount = new Set(matches.map((m) => m.range.startLineNumber)).size;
  if (matches.length === 0) {
    if (flags.error) ctx.error(vimError.notFound(pattern));
    return;
  }
  if (flags.count) {
    ctx.message(
      `${String(matches.length)} 箇所該当しました (計 ${String(lineCount)} 行内)`,
    );
    return;
  }
  const parts = parseReplacement(replacement);
  if (flags.ask) {
    confirmEach(ctx, parts, matches);
    return;
  }
  const edits = matches.map((m) => ({
    range: m.range,
    text: expandReplacement(parts, m.groups),
  }));
  const refs = edits.map((e) => ctx.edit(e.range, e.text));
  // each cursor goes to the last substituted line of its span (of the
  // range, when one was typed: wherever the cursor was)
  const explicit = command.spans !== undefined;
  ctx.cursors.cursors.forEach((cursor, index) => {
    const line = cursor.head.lineNumber;
    const span = explicit
      ? undefined
      : spans.find((s) => s.start <= line && line <= s.end);
    let last = -1;
    matches.forEach((m, i) => {
      const l = m.range.startLineNumber;
      if (span === undefined || (l >= span.start && l <= span.end)) last = i;
    });
    if (last < 0) return;
    ctx.placeCursor(index, (after) => {
      const lineNumber = after.rangeOf(refs[last]).endLineNumber;
      return firstNonBlankOf(after.buffer, lineNumber);
    });
  });
  sayReplaced(ctx, matches.length, lineCount);
  if (flags.print) {
    const shown = lastLines(ctx, edits);
    const text = shown.lines[shown.lines.length - 1];
    const number = shown.first + shown.lines.length - 1;
    ctx.message(
      `${flags.number ? `${String(number)}\t` : ""}${flags.list ? `${controlsShown(text)}$` : text}`,
    );
  }
}

// ---- the c flag: a question for each match ---------------------------------------------

/** A match still to ask about: its range now, and the line it started on before any edit. */
interface Asked {
  readonly range: Range;
  readonly groups: readonly (string | undefined)[];
  readonly line: number;
}

/** What the answers so far did. */
interface Answered {
  /** Where the cursor goes back to when nothing is replaced. */
  readonly start: Pos;
  readonly replaced: number;
  /** The lines (as first matched) with a replacement. */
  readonly lines: ReadonlySet<number>;
  /** The line the last replacement ends on, now. */
  readonly lastLine: number | undefined;
}

const ANSWERS = [
  { key: "y", label: "置換" },
  { key: "n", label: "スキップ" },
  { key: "a", label: "すべて置換" },
  { key: "l", label: "置換して終了" },
  { key: "q", label: "終了" },
  { key: "<C-e>", label: "下にスクロール" },
  { key: "<C-y>", label: "上にスクロール" },
  { key: "<Esc>", label: "終了", hidden: true },
] as const;

/**
 * `:s///c` (`:help :s_c`): ask about each match in turn, the cursor on it
 * and the page highlighting it (`Question.range`): `y` replaces it, `n`
 * skips it, `a` replaces it and all the rest, `l` replaces it and stops,
 * `q` and `<Esc>` stop, `CTRL-E` / `CTRL-Y` scroll and ask again. Each
 * replacement shows at once; all of them are one undo step. After it the
 * cursor is on the first non-blank of the last line replaced, or back where
 * it was when nothing was.
 */
function confirmEach(
  ctx: ExContext,
  parts: readonly Part[],
  matches: readonly SubstituteMatch[],
): void {
  const answered: Answered = {
    start: ctx.cursors.cursors[ctx.cursors.primary].head,
    replaced: 0,
    lines: new Set(),
    lastLine: undefined,
  };
  const left = matches.map((m) => ({
    range: m.range,
    groups: m.groups,
    line: m.range.startLineNumber,
  }));
  askAbout(ctx, parts, left, answered);
}

function askAbout(
  ctx: ExContext,
  parts: readonly Part[],
  left: readonly Asked[],
  answered: Answered,
): void {
  const here = left[0];
  const at = {
    lineNumber: here.range.startLineNumber,
    column: here.range.startColumn,
  };
  // the match's start in the coordinates after this command's edits
  ctx.placeCursors([() => at], 0);
  const asked = ctx.ask(
    {
      text: "置換後",
      quoted: expandReplacement(parts, here.groups),
      range: here.range,
      answers: ANSWERS,
    },
    (next, key) => {
      answer(next, key, parts, left, answered);
    },
  );
  if (!asked) {
    ctx.error(
      "E: c フラグは入力による回答を求めます: 送り込まれたキーや `.`、別の質問の待機中には使えません",
    );
  }
}

function answer(
  ctx: ExContext,
  key: string,
  parts: readonly Part[],
  left: readonly Asked[],
  answered: Answered,
): void {
  switch (key) {
    case "<C-e>":
    case "<C-y>":
      ctx.view.scrollByViewLines(key === "<C-e>" ? 1 : -1);
      askAbout(ctx, parts, left, answered);
      return;
    case "n":
      if (left.length > 1) askAbout(ctx, parts, left.slice(1), answered);
      else done(ctx, answered);
      return;
    case "y":
    case "l":
    case "a": {
      const count = key === "a" ? left.length : 1;
      const now = replace(ctx, parts, left.slice(0, count), answered);
      const rest = left.slice(count);
      if (key === "y" && rest.length > 0) {
        askAbout(ctx, parts, mapAsked(rest, now.edits), now.answered);
      } else {
        done(ctx, now.answered);
      }
      return;
    }
    default:
      done(ctx, answered);
  }
}

/** Replace `which` (in the coordinates before this command's edits). */
function replace(
  ctx: ExContext,
  parts: readonly Part[],
  which: readonly Asked[],
  answered: Answered,
): { edits: TextEdit[]; answered: Answered } {
  const edits = which.map((m) => ({
    range: m.range,
    text: expandReplacement(parts, m.groups),
  }));
  for (const e of edits) ctx.edit(e.range, e.text);
  const last = edits[edits.length - 1];
  const lines = new Set(answered.lines);
  for (const m of which) lines.add(m.line);
  return {
    edits,
    answered: {
      start: answered.start,
      replaced: answered.replaced + which.length,
      lines,
      lastLine: mapPos(
        {
          lineNumber: last.range.endLineNumber,
          column: last.range.endColumn,
        },
        edits,
      ).pos.lineNumber,
    },
  };
}

/** The matches left, in the coordinates after `edits`. */
function mapAsked(left: readonly Asked[], edits: readonly TextEdit[]): Asked[] {
  return left.map((m) => {
    const start = mapPos(
      { lineNumber: m.range.startLineNumber, column: m.range.startColumn },
      edits,
    ).pos;
    const end = mapPos(
      { lineNumber: m.range.endLineNumber, column: m.range.endColumn },
      edits,
    ).pos;
    return {
      ...m,
      range: range(start, end),
    };
  });
}

/** No more questions: the cursor, and how many were replaced. */
function done(ctx: ExContext, answered: Answered): void {
  const line = answered.lastLine;
  ctx.placeCursors(
    [
      line === undefined
        ? answered.start
        : (after) => firstNonBlankOf(after.buffer, line),
    ],
    0,
  );
  sayReplaced(ctx, answered.replaced, answered.lines.size);
}

/** `:s` and what repeats it: `undefined` when there is nothing to repeat. */
function substitute(
  ctx: ExContext,
  command: ExCommand,
  how: { readonly forceKeep: boolean; readonly forceSearch: boolean },
): void {
  const parsed = parseSubstitute(command.args);
  if (parsed.trailing !== undefined) {
    ctx.error(vimError.trailing(parsed.trailing));
    return;
  }
  if (parsed.count === 0) {
    ctx.error(vimError.count);
    return;
  }
  const previous = ctx.get(lastSubstitute);
  const typed = readFlags(
    (how.forceKeep && !parsed.flags.startsWith("&") ? "&" : "") + parsed.flags,
    previous?.flags,
  );
  if (parsed.pattern === undefined && previous === undefined) {
    ctx.error(vimError.noPreviousSubstitute);
    return;
  }
  // The last search's, with its case; else the one typed, or the last `:s`'s.
  const checked = takePattern(
    ctx,
    parsed.pattern ??
      (typed.searchPattern || how.forceSearch ? undefined : previous),
  );
  const taken = ctx.get(lastSearch);
  const wanted: LastSubstitute = {
    pattern: taken?.pattern ?? "",
    noSmartcase: taken?.noSmartcase === true,
    replacement:
      parsed.pattern === undefined
        ? (previous?.replacement ?? "")
        : (parsed.replacement ?? ""),
    flags: typed.flags,
  };
  if (taken !== undefined) ctx.set(lastSubstitute, wanted);
  if ("error" in checked) {
    ctx.error(checked.error);
    return;
  }
  run(ctx, command, { ...wanted, count: parsed.count });
}

export const substituteCommand = defineEx({
  name: "substitute",
  title: "パターンに一致する部分を置き換える",
  english: "Replace what matches a pattern",
  abbreviation: "s",
  range: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: false });
  },
});

/** `:&`: the last `:s` again, its pattern and replacement, the flags typed. */
export const substituteAgain = defineEx({
  name: "&",
  title: "直前の置換をもう一度（フラグは入力したもの）",
  english: "Repeat the last substitute (with the flags typed)",
  range: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: false });
  },
});

/** `:&&`: as `:&`, with the same flags. */
export const substituteAgainKeep = defineEx({
  name: "&&",
  title: "直前の置換を同じフラグでもう一度",
  english: "Repeat the last substitute with the same flags",
  range: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: true, forceSearch: false });
  },
});

/** `:~`: as `:&r`, with the last search pattern. */
export const substituteSearch = defineEx({
  name: "~",
  title: "直前の置換を直前の検索パターンでもう一度",
  english: "Repeat the last substitute with the last search pattern",
  range: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: true });
  },
});

/** `&`: `:&&`, the last substitute with its flags (Neovim's default mapping). */
export const repeatSubstitute = defineAction({
  id: "repeatSubstitute",
  title: "直前の置換を繰り返す",
  english: "Repeat Last Substitute",
  keys: ["&"],
  run(ctx) {
    ctx.runEx("&&");
  },
});

/** `g&`: `:%s//~/&`, the last substitute with its flags on every line, with the last search pattern. */
export const repeatSubstituteAll = defineAction({
  id: "repeatSubstituteAll",
  title: "直前の置換をすべての行で繰り返す",
  english: "Repeat Last Substitute on All Lines",
  keys: ["g&"],
  run(ctx) {
    ctx.runEx("%&&r");
  },
});

// ---- `editor.incremental_command` --------------------------------------------------------------------

/** What the preview reads and draws on (`HighlightHost`'s part of it). */
export interface PreviewHost {
  readonly buffer: Lines;
  readonly view: Pick<
    View,
    "visibleViewLines" | "viewLineCount" | "viewLineRange"
  > & {
    setHighlights(kind: HighlightKind, ranges: readonly Range[]): void;
  };
  option<T extends OptionValue>(ref: OptionRef<T>): T;
}

/**
 * The matches the `:s` argument `args` typed so far would replace in
 * `spans`, on the lines shown (`shownLines`: a preview is drawn, so `:%s`
 * costs the screen, not the buffer), or none when it is not far enough (no
 * pattern yet), the pattern does not compile, or it matches nothing. A
 * half-typed line is no error.
 */
export function previewSubstitute(
  host: PreviewHost,
  all: readonly LineSpan[],
  args: string,
): Range[] {
  const shown = shownLines(host.view);
  const spans = all.flatMap((span): LineSpan[] => {
    const start = Math.max(span.start, shown.start);
    const end = Math.min(span.end, shown.end);
    return start <= end ? [{ start, end }] : [];
  });
  const parsed = parseSubstitute(args);
  if (parsed.pattern === undefined || parsed.pattern === "") return [];
  if (regexError(parsed.pattern) !== undefined) return [];
  const { flags } = readFlags(parsed.flags, undefined);
  const matchCase = matchesCase(host, flags, { pattern: parsed.pattern });
  return substituteMatches(
    host.buffer,
    spans,
    parsed.pattern,
    matchCase,
    flags.all,
  ).map((m) => m.range);
}

/**
 * The command line typed `:s…`: draw its matches as the `"substitute"`
 * highlights, when `editor.incremental_command` is on. The page calls it as the line
 * changes, with the spans of the line's range, and `endSubstitutePreview`
 * when it ends.
 */
export function showSubstitutePreview(
  host: PreviewHost,
  spans: readonly LineSpan[],
  args: string,
): void {
  if (host.option(inccommand) === "") return;
  host.view.setHighlights("substitute", previewSubstitute(host, spans, args));
}

/**
 * What a typed command line previews (the page's `editor.incremental_command`): the spans
 * and the argument of its last command when that is `:s` (as typed so far),
 * resolved against `ctx` as the line would run (a pattern address is
 * searched, the last search not changed: give a `ctx` whose `set` does
 * nothing); `undefined` when it is no `:s`, or when it does not parse or
 * resolve yet.
 */
export function substituteLinePreview(
  ctx: CommandContext,
  line: string,
  registry: Registry,
): { readonly spans: readonly LineSpan[]; readonly args: string } | undefined {
  const parsed = parseExLine(line, registry).at(-1);
  if (parsed?.entry?.name !== "substitute" || parsed.error !== undefined) {
    return undefined;
  }
  const command = resolveCommand(ctx, parsed);
  if ("error" in command) return undefined;
  return { spans: exSpans(ctx, command, "."), args: command.args };
}

export function endSubstitutePreview(host: PreviewHost): void {
  host.view.setHighlights("substitute", []);
}
