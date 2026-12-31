/**
 * `:substitute` and its repeats (`:help :s`, `:help :&`, `:help :~`, `:help &`,
 * `:help g&`). Patterns: `docs/editor.md` "Search"; the replacement is the find
 * widget's: `$1` `$&` `$$`, `\0`..`\9`, `\n` and `\r` (a line break), `\t`,
 * `\\`, and the case operators `\u` `\U` `\l` `\L` `\e` `\E`. Vim's `~` (the
 * previous replacement) is not a replacement syntax here, nor are its
 * two-letter commands (`:sg`, `:si`).
 * - A match belongs to the line it starts on; after a match a global
 *   substitution goes on after it, and stops at the end of the line (so
 *   `s/x*\/-/g` on `abc` gives `-a-b-c`, as Vim's).
 * - With the `n` flag nothing moves (Neovim's cursor goes to column 1), and the
 *   cursor is at the first non-blank after `:s/\n//` too (Neovim runs that as
 *   `:join`). The last line has no line break after it to match.
 * - `:s&` is `:&&` (to Neovim that `&` is a delimiter, with an empty pattern
 *   and replacement after it), and the flag may be typed twice.
 */

import { fromEnds, type LineSpan, spanHas, allLines } from "../../lineSpans";
import { LineReader, mayDelimit } from "../../../../model/lineHead";
import { vimError, uncoded } from "../../../../model/vimErrors";
import { lineEnd, linesOf, type Lines } from "../../buffer";
import { type HighlightHost, shownLines } from "../../actions/highlight";
import type {
  CommandContext,
  ExCommand,
  ExContext,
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
  patternShown,
  pastCharacter,
  casedFor,
  regexError,
  type Pattern,
  takePattern,
  compiled,
  type CasedPattern,
} from "../../search";
import {
  primaryOf,
  range,
  rangeEnd,
  rangeStart,
  type TextEdit,
} from "../../types";
import { exSpans, parseExLine, resolveCommand } from "../dispatch";
import {
  lastSubstitute,
  NO_FLAGS,
  type LastSubstitute,
  type SubstituteFlags,
} from "../lastSubstitute";
import { inGlobal } from "./global";
import { toLastLineOf } from "../../change";
import { firstNonBlankOf } from "../../targets";
import { controlsShown, lowerOf, upperOf } from "../../text";

// ---- parsing the argument --------------------------------------------------------

export interface ParsedSubstitute {
  /** `undefined`: `:s [flags] [count]` repeats the last one. */
  readonly pattern?: string;
  /** The pattern as typed (`LineReader.pattern`). */
  readonly typed?: string;
  readonly replacement?: string;
  readonly flags: string;
  readonly count?: number;
  /** Where the line ends, for `editor.incremental_command`: in the pattern (no delimiter after it yet), in the replacement, or after it. */
  readonly upTo?: "pattern" | "replacement" | "flags";
  /** What follows the flags and count (E488). */
  readonly trailing?: string;
}

const FLAG_TAIL = /^[ \t]*(&?[cegiInp#lr]*)[ \t]*(\d*)[ \t]*/u;

function flagTail(
  text: string,
): Pick<ParsedSubstitute, "flags" | "count" | "trailing"> {
  const [all, flags, count] = FLAG_TAIL.exec(text) as RegExpExecArray;
  const trailing = text.slice(all.length);
  return {
    flags,
    count: count === "" ? undefined : Number(count),
    ...(trailing === "" ? {} : { trailing }),
  };
}

export function parseSubstitute(args: string): ParsedSubstitute {
  const d = args[0];
  // `&` is a flag (`:s&`), and `\` starts Vim's names of earlier patterns.
  if (!mayDelimit(d) || d === "&" || d === "\\") {
    return flagTail(args);
  }
  const r = new LineReader(args, 1);
  const { text: pattern, typed, closed } = r.pattern(d);
  if (!closed)
    return { pattern, typed, replacement: "", flags: "", upTo: "pattern" };
  const { text: replacement, closed: whole } = r.delimited(d);
  const upTo = whole ? "flags" : "replacement";
  return {
    pattern,
    typed,
    replacement,
    upTo,
    ...flagTail(args.slice(r.i)),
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

type CaseChange = "u" | "U" | "l" | "L" | "E";

type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "group"; readonly n: number; readonly digits: string }
  | { readonly kind: "case"; readonly op: CaseChange };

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
          op: (next === "e" ? "E" : next) as CaseChange,
        });
      } else text += next;
      continue;
    }
    text += c;
  }
  flush();
  return parts;
}

/** `groups[0]` is the match. */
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
        c = once === "u" ? upperOf(c) : lowerOf(c);
        once = undefined;
      } else if (mode !== undefined) {
        c = mode === "U" ? upperOf(c) : lowerOf(c);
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

const replacements = (
  parts: readonly Part[],
  matches: readonly SubstituteMatch[],
): TextEdit[] =>
  matches.map(({ range, groups }) => ({
    range,
    text: expandReplacement(parts, groups),
  }));

// ---- finding the matches ---------------------------------------------------------

export interface SubstituteMatch {
  readonly range: Range;
  readonly groups: readonly (string | undefined)[];
}

/**
 * Each starts on a line of a span; what follows a match that took a line break
 * is the line it ended on. `search`'s pattern must compile.
 */
export function substituteMatches(
  lines: Lines,
  spans: readonly LineSpan[],
  search: CasedPattern,
  all: boolean,
): SubstituteMatch[] {
  // The lines searched: the spans', or for a pattern that may cross a line
  // break (and look behind or past one) the whole buffer.
  if (spans.length === 0) return [];
  const text = new JoinedLines(
    lines,
    mayCrossLines(search.pattern)
      ? allLines(lines)
      : {
          start: Math.min(...spans.map((span) => span.start)),
          end: Math.max(...spans.map((span) => span.end)),
        },
  );
  const { value } = text;
  const regex = compiled(search);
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
      // An empty match right after a match is none (`aa`, `:s/a*/x/g`: one).
      if (out.length === 0 || end > consumed || m.index > consumed)
        out.push({
          range: range(text.pos(m.index), text.pos(end)),
          groups: [...m],
        });
      consumed = end;
      if (!all) {
        const line = text.lineAt(end);
        if (line > text.lineAt(m.index)) {
          from = end;
          continue;
        }
        const next = line + 1;
        if (next > text.span.end) break;
        from = text.startOf(next);
        continue;
      }
      let next = end;
      if (m[0] === "") {
        if (end >= value.length) break;
        next = pastCharacter(value, end);
      }
      // the end of a line is not searched again (after a match, as Vim's)
      const l = text.lineAt(next);
      if (next === text.endOf(l) && next !== text.startOf(l)) {
        if (l + 1 > text.span.end) break;
        next = text.startOf(l + 1);
      }
      from = next;
    }
  }
  return out;
}

// ---- running it ---------------------------------------------------------------------

interface Wanted extends LastSubstitute {
  readonly replacement: string;
  readonly count: number | undefined;
}

/** The text of the lines the last group of edits touched, after them, and where it starts. */
function lastLines(
  ctx: ExContext,
  edits: readonly TextEdit[],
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
  const textTo = (to: Pos) => ctx.buffer.getValueInRange(range(at, to));
  for (const e of group) {
    text += textTo(rangeStart(e.range)) + e.text;
    at = rangeEnd(e.range);
  }
  text += textTo(lineEnd(ctx.buffer, endLine));
  return { first: startLine + delta, lines: linesOf(text) };
}

/** Told past 'report' (2). */
function sayReplaced(ctx: ExContext, places: number, lines: number): void {
  if (places > 2)
    ctx.message(
      `${String(places)} 箇所置換しました (計 ${String(lines)} 行内)`,
    );
}

/** Its case by its `i` or `I`, else as a search for it has. */
function casedBy(
  ctx: Pick<ExContext, "option">,
  flags: SubstituteFlags,
  wanted: Pattern,
): CasedPattern {
  return flags.ignoreCase === undefined
    ? casedFor(ctx, wanted)
    : { pattern: wanted.pattern, matchCase: !flags.ignoreCase };
}

function run(ctx: ExContext, command: ExCommand, wanted: Wanted): void {
  const { replacement, flags } = wanted;
  let spans = exSpans(ctx, command, ".");
  if (wanted.count !== undefined)
    spans = fromEnds(spans, wanted.count, ctx.buffer.getLineCount());
  const matches = substituteMatches(
    ctx.buffer,
    spans,
    casedBy(ctx, flags, wanted),
    flags.all,
  );
  const lineCount = new Set(matches.map((m) => m.range.startLineNumber)).size;
  if (matches.length === 0) {
    // `:g` goes on to its next line, as Vim's
    if (flags.error && !inGlobal(ctx))
      ctx.error(vimError.notFound(patternShown(wanted)));
    return;
  }
  if (flags.count) {
    ctx.message(
      `${String(matches.length)} 箇所該当しました (計 ${String(lineCount)} 行内)`,
    );
    return;
  }
  ctx.markJump();
  const parts = parseReplacement(replacement);
  if (flags.ask) {
    confirmEach(ctx, parts, matches);
    return;
  }
  const edits = replacements(parts, matches);
  const refs = edits.map((e) => ctx.edit(e.range, e.text));
  ctx.markChanged(spans.map((lines) => ({ type: "line", lines })));
  // a range typed is one span, wherever the cursor was
  const explicit = command.spans !== undefined;
  ctx.cursors.cursors.forEach((cursor, index) => {
    const line = cursor.head.lineNumber;
    const span = explicit ? undefined : spans.find((s) => spanHas(s, line));
    let last = -1;
    matches.forEach((m, i) => {
      const l = m.range.startLineNumber;
      if (span === undefined || spanHas(span, l)) last = i;
    });
    if (last < 0) return;
    ctx.placeCursor(index, toLastLineOf(refs[last]));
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
interface Asked extends SubstituteMatch {
  readonly line: number;
}

/** `left`: the matches to ask about, the first of them now. */
interface Confirming {
  readonly parts: readonly Part[];
  readonly left: readonly Asked[];
  readonly answered: Answered;
}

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
 * `:s///c` (`:help :s_c`). Each replacement shows at once; all of them are one
 * undo step.
 */
function confirmEach(
  ctx: ExContext,
  parts: readonly Part[],
  matches: readonly SubstituteMatch[],
): void {
  const answered: Answered = {
    start: primaryOf(ctx.cursors).head,
    replaced: 0,
    lines: new Set(),
    lastLine: undefined,
  };
  const left = matches.map((m) => ({
    range: m.range,
    groups: m.groups,
    line: m.range.startLineNumber,
  }));
  askAbout(ctx, { parts, left, answered });
}

function askAbout(ctx: ExContext, now: Confirming): void {
  const { parts, left } = now;
  const here = left[0];
  const at = rangeStart(here.range);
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
      answer(next, key, now);
    },
  );
  if (!asked) {
    ctx.error(
      uncoded(
        "c フラグは入力による回答を求めます: 送り込まれたキーや `.`、別の質問の待機中には使えません",
      ),
    );
  }
}

function answer(ctx: ExContext, key: string, confirming: Confirming): void {
  const { left, answered } = confirming;
  switch (key) {
    case "<C-e>":
    case "<C-y>":
      ctx.view.scrollByViewLines(key === "<C-e>" ? 1 : -1);
      askAbout(ctx, confirming);
      return;
    case "n":
      if (left.length > 1)
        askAbout(ctx, { ...confirming, left: left.slice(1) });
      else done(ctx, answered);
      return;
    case "y":
    case "l":
    case "a": {
      const count = key === "a" ? left.length : 1;
      const now = replace(ctx, confirming, count);
      const rest = left.slice(count);
      if (key === "y" && rest.length > 0) {
        askAbout(ctx, {
          ...confirming,
          left: mapAsked(rest, now.edits),
          answered: now.answered,
        });
      } else {
        done(ctx, now.answered);
      }
      return;
    }
    default:
      done(ctx, answered);
  }
}

/** In the coordinates before this command's edits. */
function replace(
  ctx: ExContext,
  { parts, left, answered }: Confirming,
  count: number,
): { edits: TextEdit[]; answered: Answered } {
  const which = left.slice(0, count);
  const edits = replacements(parts, which);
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
      lastLine: mapPos(rangeEnd(last.range), edits).pos.lineNumber,
    },
  };
}

/** In the coordinates after `edits`. */
function mapAsked(left: readonly Asked[], edits: readonly TextEdit[]): Asked[] {
  return left.map((m) => {
    const start = mapPos(rangeStart(m.range), edits).pos;
    const end = mapPos(rangeEnd(m.range), edits).pos;
    return {
      ...m,
      range: range(start, end),
    };
  });
}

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
  const replacement =
    parsed.pattern === undefined
      ? previous?.replacement
      : (parsed.replacement ?? "");
  if (replacement === undefined) {
    ctx.error(vimError.noPreviousSubstitute);
    return;
  }
  // The last search's, with its case; else the one typed, or the last `:s`'s.
  const checked = takePattern(
    ctx,
    parsed.pattern !== undefined
      ? { pattern: parsed.pattern, typed: parsed.typed }
      : typed.searchPattern || how.forceSearch
        ? undefined
        : previous,
  );
  const taken = ctx.get(lastSearch);
  const wanted = {
    pattern: taken?.pattern ?? "",
    typed: taken?.typed,
    noSmartcase: taken?.noSmartcase === true,
    replacement,
    flags: typed.flags,
  };
  if (taken !== undefined) ctx.set(lastSubstitute, wanted);
  if (checked.kind === "refused") {
    ctx.error(checked.refusal);
    return;
  }
  run(ctx, command, { ...wanted, count: parsed.count });
}

export const substituteCommand = defineEx({
  name: "substitute",
  title: "パターンに一致する部分を置き換える",
  english: "Replace what matches a pattern",
  abbreviation: "s",
  bang: "argument",
  range: true,
  bar: "afterPattern",
  args: "raw",
  text: true,
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: false });
  },
});

export const substituteAgain = defineEx({
  name: "&",
  title: "直前の置換をもう一度（フラグは入力したもの）",
  english: "Repeat the last substitute (with the flags typed)",
  range: true,
  bar: true,
  args: "raw",
  text: true,
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: false });
  },
});

export const substituteAgainKeep = defineEx({
  name: "&&",
  title: "直前の置換を同じフラグでもう一度",
  english: "Repeat the last substitute with the same flags",
  range: true,
  bar: true,
  args: "raw",
  text: true,
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: true, forceSearch: false });
  },
});

export const substituteSearch = defineEx({
  name: "~",
  title: "直前の置換を直前の検索パターンでもう一度",
  english: "Repeat the last substitute with the last search pattern",
  range: true,
  bar: true,
  args: "raw",
  text: true,
  run(ctx, command) {
    substitute(ctx, command, { forceKeep: false, forceSearch: true });
  },
});

/** Neovim's default mapping. */
export const repeatSubstitute = defineAction({
  id: "repeatSubstitute",
  title: "直前の置換を繰り返す",
  english: "Repeat Last Substitute",
  keys: ["&"],
  run(ctx) {
    ctx.runEx("&&");
  },
});

/** `:%s//~/&` in one. */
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

export type PreviewHost = Pick<HighlightHost, "view" | "option"> & {
  readonly buffer: Lines;
};

/**
 * The matches the `:s` argument `args` typed so far would replace, on the lines
 * shown alone: a preview is drawn, so `:%s` costs the screen, not the buffer.
 * None for a line not far enough, which is no error.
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
  return substituteMatches(
    host.buffer,
    spans,
    casedBy(host, flags, { pattern: parsed.pattern }),
    flags.all,
  ).map((m) => m.range);
}

/**
 * The page calls it as the line changes, with the spans of the line's range,
 * and `endSubstitutePreview` when it ends.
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
 * What a typed command line previews (`editor.incremental_command`): the spans
 * and the argument of its last command, resolved against `ctx` as the line
 * would run. A pattern address is searched, the last search not changed: give a
 * `ctx` whose `set` does nothing. `undefined` when it is no `:s`, or does not
 * parse or resolve yet.
 */
export function substituteLinePreview(
  ctx: CommandContext,
  line: string,
  registry: Registry,
):
  | (Pick<ExCommand, "args"> & { readonly spans: readonly LineSpan[] })
  | undefined {
  const parsed = parseExLine(line, registry).at(-1);
  if (parsed?.entry?.name !== "substitute" || parsed.error !== undefined) {
    return undefined;
  }
  const resolved = resolveCommand(ctx, parsed);
  if (resolved.kind === "refused") return undefined;
  const command = resolved.value;
  return { spans: exSpans(ctx, command, "."), args: command.args };
}

export function endSubstitutePreview(host: PreviewHost): void {
  host.view.setHighlights("substitute", []);
}
