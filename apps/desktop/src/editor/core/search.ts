/**
 * Searching the buffer (`docs/editor.md` "Search"): the engine's own search,
 * run over the `TextBuffer`, with no find widget to agree with. Pure
 * functions and the state the search commands share; the commands are
 * `motions/search.ts`'s, and `*` `#` `gn` `:s` `:g` and the highlights read
 * and write the same last search.
 *
 * Patterns are JavaScript regular expressions (flags `m` and `u`, plus `i`
 * unless the case matters); `\n` matches across lines. `editor.ignore_case` and
 * `editor.smart_case` decide the case (`patternMatchCase`).
 */

import { firstHolding } from "../../model/firstHolding";
import { columnAfter, columnBefore } from "./text";
import type { SearchKind } from "./cmdline";
import { failureText } from "../../model/failure";
import { pushHistory } from "../../model/lineHistory";
import { vimError } from "../../model/vimErrors";
import { lineEnd, type Lines } from "./buffer";
import type { CommandContext, StateRef } from "./context";
import { ignorecase, smartcase, wrapscan } from "./options/search";
import { defineState } from "./registry";

import type { Pos } from "./types";

/** The last search pattern, what `n` `N` `//` `:s//` `gn` search for. */
export interface LastSearch {
  readonly pattern: string;
  /** `?` (and so `n` goes backward). */
  readonly backwards: boolean;
  /** The offset typed after the pattern (`e+1`), or `undefined`. */
  readonly offset: string | undefined;
  /**
   * `editor.smart_case` is not used for it, nor for `n` `N` after it (`*` `#` `gd`
   * `gD`, visual `*` `#`; `:help 'smartcase'`).
   */
  readonly noSmartcase?: boolean;
}

export const lastSearch = defineState<LastSearch | undefined>({
  id: "search.last",
  scope: "engine",
  init: () => undefined,
});

/** The `/` and `?` lines typed, oldest first (without the delimiter), for the command line's history. */
export const searchHistory = defineState<readonly string[]>({
  id: "search.history",
  scope: "engine",
  init: () => [],
});

/** Why a JavaScript regular expression does not compile, or `undefined`. */
export function regexError(pattern: string): string | undefined {
  try {
    compiled(pattern, true);
    return undefined;
  } catch (e) {
    return failureText(e);
  }
}

/** Whether `pattern` can be searched for: something is written, and it compiles. */
export function isSearchable(pattern: string): boolean {
  return pattern !== "" && regexError(pattern) === undefined;
}

/**
 * `pattern` (which must compile: `regexError`) as the searches run it: each
 * match in turn, from `lastIndex` on, or the first in one line.
 */
export function compiled(
  pattern: string,
  matchCase: boolean,
  finds: "each" | "first" = "each",
): RegExp {
  return new RegExp(
    pattern,
    `${finds === "each" ? "gm" : ""}${matchCase ? "" : "i"}u`,
  );
}

/** Where a search is among what it finds, 0 before the first. */
export interface SearchPlace {
  readonly index: number;
  readonly total: number;
}

/** A search's matches, as the status bar counts them. */
export interface SearchCount extends SearchPlace {
  readonly pattern: string;
}

/** What a search line typed so far finds. */
export type TypedCount =
  | ({ readonly kind: "count" } & SearchPlace)
  | { readonly kind: "invalid"; readonly reason: string };

/** `3/17`. */
export function placeWords({ index, total }: SearchPlace): string {
  return `${String(index)}/${String(total)}`;
}

/** A pattern and what goes with it for its case. */
type Pattern = Pick<LastSearch, "pattern" | "noSmartcase">;

/** `wanted` where a command can search for it, or the error that says why not. */
export function checkedPattern<P extends Pattern>(
  wanted: P | undefined,
): P | { readonly error: string } {
  if (wanted === undefined) return { error: vimError.noPreviousPattern };
  const invalid = regexError(wanted.pattern);
  return invalid === undefined
    ? wanted
    : { error: vimError.pattern(wanted.pattern, invalid) };
}

/** `typed`, or with nothing typed the last search. */
function wantedPattern(
  typed: string | Pattern | undefined,
  last: LastSearch | undefined,
): Pattern | undefined {
  if (typed === undefined || typed === "") return last;
  return typeof typed === "string" ? { pattern: typed } : typed;
}

/** What a command searches for: `typed`, or with nothing typed the last search, its case as it was. */
export function patternOf(
  ctx: { get<T>(ref: StateRef<T>): T },
  typed?: string,
): Pattern | { readonly error: string } {
  return checkedPattern(wantedPattern(typed, ctx.get(lastSearch)));
}

/**
 * `patternOf` made the last search, as Vim does: one that does not compile
 * too, so that `n` says so again rather than find what was searched before.
 * `how`: the direction and offset asked for; the last search's without one.
 */
export function takePattern(
  ctx: Pick<CommandContext, "get" | "set">,
  typed: string | Pattern | undefined,
  how?: Pick<LastSearch, "backwards" | "offset">,
): Pattern | { readonly error: string } {
  const last = ctx.get(lastSearch);
  const wanted = wantedPattern(typed, last);
  if (wanted !== undefined)
    ctx.set(lastSearch, {
      pattern: wanted.pattern,
      noSmartcase: wanted.noSmartcase,
      backwards: how?.backwards ?? last?.backwards ?? false,
      offset: how === undefined ? last?.offset : how.offset,
    });
  return checkedPattern(wanted);
}

/** `text` is one of the search lines typed, the newest. */
export function noteSearch(
  ctx: Pick<CommandContext, "get" | "set">,
  text: string,
): void {
  ctx.set(searchHistory, pushHistory(ctx.get(searchHistory), text));
}

/** A piece of the text (`*`, `gd`) becomes the last search, and one of the lines typed. */
export function searchForText(
  ctx: Pick<CommandContext, "get" | "set">,
  pattern: string,
  backwards: boolean,
): void {
  noteSearch(ctx, pattern);
  ctx.set(lastSearch, {
    pattern,
    backwards,
    offset: undefined,
    noSmartcase: true,
  });
}

/** What a search that found nothing says: nowhere, or not up to the end it stops at. */
export function missedText(
  ctx: Pick<CommandContext, "option">,
  pattern: string,
  backwards: boolean,
): string {
  return ctx.option(wrapscan)
    ? vimError.notFound(pattern)
    : backwards
      ? vimError.notFoundToTheStart(pattern)
      : vimError.notFoundToTheEnd(pattern);
}

/** A cursor's search found nothing. One that stopped at the end fails for that cursor alone: the others go on. */
export function sayMissed(
  ctx: Pick<CommandContext, "option" | "error" | "message">,
  pattern: string,
  backwards: boolean,
): void {
  const text = missedText(ctx, pattern, backwards);
  if (ctx.option(wrapscan)) ctx.error(text);
  else ctx.message(text);
}

/**
 * Whether a pattern matches case (`editor.ignore_case`, `editor.smart_case`): with
 * `editor.smart_case` an uppercase letter in the pattern makes it match case; the
 * letters of escapes (`\W` `\S` `\D` `\B` `\p{Lu}` `é` ...) and group
 * names do not count.
 */
export function patternMatchCase(
  pattern: string,
  ignorecase: boolean,
  smartcase: boolean,
): boolean {
  if (!ignorecase) return true;
  if (!smartcase) return false;
  const bare = pattern.replace(
    /\\[pPk]\{[^}]*\}|\\k<[^>]*>|\(\?<[^>=!][^>]*>|\\u\{[0-9a-fA-F]+\}|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\\c[A-Za-z]|\\./gu,
    "",
  );
  return /\p{Lu}/u.test(bare);
}

/** Whether a search for `search` matches case, by the options (`editor.ignore_case`, `editor.smart_case`). */
export function matchCaseFor(
  ctx: Pick<CommandContext, "option">,
  search: Pattern,
): boolean {
  return patternMatchCase(
    search.pattern,
    ctx.option(ignorecase),
    ctx.option(smartcase) && search.noSmartcase !== true,
  );
}

/** A search line `pat/e+1` split into the pattern and the offset (`:help search-offset`). */
export function splitSearchOffset(
  text: string,
  delimiter: SearchKind,
): { pattern: string; offset: string | undefined } {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === delimiter) {
      return { pattern: text.slice(0, i), offset: text.slice(i + 1) };
    }
  }
  return { pattern: text, offset: undefined };
}

/** A search offset (`e`, `s-1`, `+2`, `b`), parsed. */
export type SearchOffset =
  | { readonly kind: "line"; readonly n: number }
  | { readonly kind: "start" | "end"; readonly n: number };

/** `undefined` when `offset` is not an offset (`:help search-offset`). */
export function parseOffset(offset: string): SearchOffset | undefined {
  const m = /^([esb]?)([+-]?)(\d*)$/u.exec(offset);
  if (!m) return undefined;
  const [, kind, sign, digits] = m;
  const magnitude = digits === "" ? (sign === "" ? 0 : 1) : Number(digits);
  const n = sign === "-" ? -magnitude : magnitude;
  if (kind === "") return { kind: "line", n };
  return { kind: kind === "e" ? "end" : "start", n };
}

/**
 * Whether `pattern` may match a line break, judged by its spelling and on
 * the safe side: a literal or escaped line break, a class that is negated,
 * holds an escape or a range from a control character, and the escapes
 * that can stand for one (`\s \S \W \D \p \P \x \u \c`). A pattern that
 * cannot is searched line by line (`findMatch`, `matchesIn`), with the
 * same matches as over the whole text: `^` `$` `\b` and the lookarounds see
 * a line's ends as they see them around its `\n`.
 */
export function mayCrossLines(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\n" || c === "\r") return true;
    if (c === "\\") {
      if ("nrsSWDpPxuc".includes(pattern[i + 1] ?? "")) return true;
      i++;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      if (pattern[j] === "^") return true;
      for (; j < pattern.length && pattern[j] !== "]"; j++) {
        const k = pattern[j];
        if (k === "\\" || k === "\n" || k === "\r") return true;
        if (
          k === "-" &&
          j > i + 1 &&
          pattern[j + 1] !== "]" &&
          pattern.charCodeAt(j - 1) <= 13
        )
          return true;
      }
      i = j;
    }
  }
  return false;
}

/** Lines `first`..`last` of a buffer (all of them, unless said) as the patterns see them: joined, and where each starts. */
export class JoinedLines {
  readonly value: string;
  private readonly starts: number[] = [];

  constructor(
    lines: Lines,
    private readonly first = 1,
    readonly last = lines.getLineCount(),
  ) {
    const parts: string[] = [];
    let at = 0;
    for (let l = first; l <= last; l++) {
      const text = lines.getLineContent(l);
      this.starts.push(at);
      parts.push(text);
      at += text.length + 1;
    }
    this.value = parts.join("\n");
  }

  /** The offset `line` starts at. */
  startOf(line: number): number {
    return this.starts[line - this.first];
  }

  /** The offset of `line`'s end, before its line break. */
  endOf(line: number): number {
    return line < this.last ? this.startOf(line + 1) - 1 : this.value.length;
  }

  offset(p: Pos): number {
    return this.startOf(p.lineNumber) + p.column - 1;
  }

  /** The line `offset` is on. */
  lineAt(offset: number): number {
    // The line before the first that starts past it.
    const past = firstHolding(
      1,
      this.starts.length,
      (at) => this.starts[at] > offset,
    );
    return past - 1 + this.first;
  }

  pos(offset: number): Pos {
    const lineNumber = this.lineAt(offset);
    return { lineNumber, column: offset - this.startOf(lineNumber) + 1 };
  }
}

/** A buffer that says when its text changed: its joined text is kept until then. */
interface Versioned {
  getVersionId(): number;
}

const texts = new WeakMap<Lines, { version: number; text: JoinedLines }>();

/** The whole text of `lines`, joined once per version of a buffer that has versions. */
export function joinedLines(lines: Lines): JoinedLines {
  const versioned = lines as Partial<Versioned>;
  if (typeof versioned.getVersionId !== "function")
    return new JoinedLines(lines);
  const version = versioned.getVersionId();
  const kept = texts.get(lines);
  if (kept?.version === version) return kept.text;
  const text = new JoinedLines(lines);
  texts.set(lines, { version, text });
  return text;
}

/** A match of one line's text. */
const onLine = (line: number, m: RegExpExecArray): Match => ({
  start: { lineNumber: line, column: m.index + 1 },
  end: { lineNumber: line, column: m.index + m[0].length + 1 },
});

/** A match of the joined text. */
const inText = (text: JoinedLines, m: RegExpExecArray): Match => ({
  start: text.pos(m.index),
  end: text.pos(m.index + m[0].length),
});

/** Where the search looks next after index `i` of `s`: past one code point, so an empty match does not stall it. */
export function pastCharacter(s: string, i: number): number {
  const code = s.codePointAt(i);
  return i + (code !== undefined && code > 0xffff ? 2 : 1);
}

export interface Match {
  readonly start: Pos;
  /** Exclusive. */
  readonly end: Pos;
}

export interface FoundMatch {
  readonly match: Match;
  /** The search went around the end (or start) of the buffer. */
  readonly wrapped: boolean;
}

/**
 * The first match after `from` (strictly: one that starts at `from` is not
 * after it), or, backwards, the last one before it. With `wrap` the search
 * goes around the buffer, and a match at `from` is found last; without, it
 * stops at the end. `undefined` when there is none. `pattern` must compile
 * (`regexError`).
 */
export function findMatch(
  lines: Lines,
  pattern: string,
  matchCase: boolean,
  from: Pos,
  backwards: boolean,
  wrap: boolean,
): FoundMatch | undefined {
  const regex = compiled(pattern, matchCase);
  if (!mayCrossLines(pattern))
    return findInLines(lines, regex, from, backwards, wrap);
  const text = joinedLines(lines);
  const here = text.offset(from);
  const found = (m: RegExpExecArray, wrapped: boolean): FoundMatch => ({
    match: inText(text, m),
    wrapped,
  });

  if (!backwards) {
    regex.lastIndex = pastCharacter(text.value, here);
    const next = regex.exec(text.value);
    if (next) return found(next, false);
    if (!wrap) return undefined;
    regex.lastIndex = 0;
    const first = regex.exec(text.value);
    return first ? found(first, true) : undefined;
  }

  let before: RegExpExecArray | undefined;
  let last: RegExpExecArray | undefined;
  regex.lastIndex = 0;
  for (let m = regex.exec(text.value); m; m = regex.exec(text.value)) {
    if (m.index < here) before = m;
    last = m;
    // matches may overlap, as Vim finds them
    regex.lastIndex = pastCharacter(text.value, m.index);
  }
  if (before) return found(before, false);
  if (!wrap) return undefined;
  return last && found(last, true);
}

/**
 * `findMatch` for a pattern that stays on one line: line by line from
 * `from`, so `n` costs the lines up to the next match, not the buffer.
 */
function findInLines(
  lines: Lines,
  regex: RegExp,
  from: Pos,
  backwards: boolean,
  wrap: boolean,
): FoundMatch | undefined {
  const count = lines.getLineCount();
  const match = (
    line: number,
    m: RegExpExecArray,
    wrapped: boolean,
  ): FoundMatch => ({
    match: onLine(line, m),
    wrapped,
  });
  /** The first match on `line` at `start` or later. */
  const first = (line: number, start: number) => {
    const text = lines.getLineContent(line);
    if (start > text.length) return null;
    regex.lastIndex = start;
    return regex.exec(text);
  };
  /** The last match on `line` that starts before `limit` (overlapping, as Vim finds them). */
  const last = (line: number, limit: number) => {
    const text = lines.getLineContent(line);
    let found: RegExpExecArray | null = null;
    regex.lastIndex = 0;
    for (let m = regex.exec(text); m && m.index < limit; m = regex.exec(text)) {
      found = m;
      if (m.index >= text.length) break;
      regex.lastIndex = pastCharacter(text, m.index);
    }
    return found;
  };

  if (!backwards) {
    const text = lines.getLineContent(from.lineNumber);
    let m = first(from.lineNumber, pastCharacter(text, from.column - 1));
    if (m) return match(from.lineNumber, m, false);
    for (let line = from.lineNumber + 1; line <= count; line++) {
      m = first(line, 0);
      if (m) return match(line, m, false);
    }
    if (!wrap) return undefined;
    for (let line = 1; line <= from.lineNumber; line++) {
      m = first(line, 0);
      if (m) return match(line, m, true);
    }
    return undefined;
  }

  let m = last(from.lineNumber, from.column - 1);
  if (m) return match(from.lineNumber, m, false);
  for (let line = from.lineNumber - 1; line >= 1; line--) {
    m = last(line, Infinity);
    if (m) return match(line, m, false);
  }
  if (!wrap) return undefined;
  for (let line = count; line >= from.lineNumber; line--) {
    m = last(line, Infinity);
    if (m) return match(line, m, true);
  }
  return undefined;
}

/**
 * The matches of `pattern` on lines `first..last` (1-based, inclusive), in
 * order, none overlapping and none empty: what the highlights draw of the
 * part of the buffer on screen. A match that starts on an earlier line and
 * reaches into these is not among them. `pattern` must compile.
 */
export function matchesIn(
  lines: Lines,
  pattern: string,
  matchCase: boolean,
  first: number,
  last: number,
): Match[] {
  const regex = compiled(pattern, matchCase);
  const out: Match[] = [];
  if (!mayCrossLines(pattern)) {
    for (let line = first; line <= last; line++) {
      const text = lines.getLineContent(line);
      regex.lastIndex = 0;
      for (let m = regex.exec(text); m; m = regex.exec(text)) {
        if (m[0] === "") {
          regex.lastIndex = pastCharacter(text, m.index);
          if (m.index >= text.length) break;
          continue;
        }
        out.push(onLine(line, m));
      }
    }
    return out;
  }
  const text = joinedLines(lines);
  const end =
    last >= lines.getLineCount()
      ? text.value.length
      : text.offset({ lineNumber: last + 1, column: 1 });
  regex.lastIndex = text.offset({ lineNumber: first, column: 1 });
  for (
    let m = regex.exec(text.value);
    m && m.index < end;
    m = regex.exec(text.value)
  ) {
    if (m[0] === "") {
      regex.lastIndex++;
      continue;
    }
    out.push(inText(text, m));
  }
  return out;
}

/** The lines of `lines` that have a match of `pattern`, an empty one too, in order. `pattern` must compile. */
export function matchingLines(
  lines: Lines,
  pattern: string,
  matchCase: boolean,
): number[] {
  const regex = compiled(pattern, matchCase);
  const out: number[] = [];
  for (let line = 1; line <= lines.getLineCount(); line++) {
    regex.lastIndex = 0;
    if (regex.test(lines.getLineContent(line))) out.push(line);
  }
  return out;
}

/** `pos` moved `n` characters (graphemes), across line ends, stopping at the buffer's ends. */
export function moveChars(lines: Lines, pos: Pos, n: number): Pos {
  let { lineNumber, column } = pos;
  const lastLine = lines.getLineCount();
  for (let step = n; step !== 0; ) {
    const text = lines.getLineContent(lineNumber);
    if (step > 0) {
      const next = columnAfter(text, column);
      if (next !== undefined) {
        column = next;
        step--;
      } else if (lineNumber < lastLine) {
        lineNumber++;
        column = 1;
        step--;
      } else {
        break;
      }
    } else {
      const before = columnBefore(text, column);
      if (before !== undefined) {
        column = before;
        step++;
      } else if (lineNumber > 1) {
        lineNumber--;
        column = lineEnd(lines, lineNumber).column;
        step++;
      } else {
        break;
      }
    }
  }
  return { lineNumber, column };
}
