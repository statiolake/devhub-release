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

import { LineReader } from "../../model/lineHead";
import { firstHolding } from "../../model/firstHolding";
import { type At, TextWalk } from "./textWalk";
import type { SearchKind } from "./cmdline";
import { failureText } from "../../model/failure";
import { pushHistory } from "../../model/lineHistory";
import {
  type EditorFailure,
  vimError,
  type EditorError,
} from "../../model/vimErrors";
import type { Lines } from "./buffer";
import type { CommandContext, StateRef } from "./context";
import { allLines, type LineSpan } from "./lineSpans";
import { ignorecase, smartcase, wrapscan } from "./options/search";
import { defineState } from "./registry";

import { clampPos } from "./cursors";
import { comparePos, range, rangeStart, type Pos, type Range } from "./types";
import { rangeInLine } from "../../model/rangeInLine";

/** The last search pattern, what `n` `N` `//` `:s//` `gn` search for. */
export interface LastSearch {
  readonly pattern: string;
  /** How it was typed, where a delimiter had to be escaped in it (`a\+b` of `:s+a\+b+x+`): what the person is shown. */
  readonly typed?: string | undefined;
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
    compiled({ pattern, matchCase: true });
    return undefined;
  } catch (e) {
    return failureText(e);
  }
}

/** Whether `pattern` can be searched for: something is written, and it compiles. */
export function isSearchable(pattern: string): boolean {
  return pattern !== "" && regexError(pattern) === undefined;
}

/** A pattern as it is run: whether it matches case is decided (`casedFor`). */
export interface CasedPattern {
  readonly pattern: string;
  readonly matchCase: boolean;
}

/**
 * `search` (whose pattern must compile: `regexError`) as the searches run it:
 * each match in turn, from `lastIndex` on, or the first in one line.
 */
export function compiled(
  { pattern, matchCase }: CasedPattern,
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

/** What `pattern`, typed so far, finds, as `counted` counts it: nothing for none typed, or why it does not compile. */
export function typedCount(
  pattern: string,
  counted: () => SearchPlace | undefined,
): TypedCount | undefined {
  if (pattern === "") return undefined;
  const reason = regexError(pattern);
  if (reason !== undefined) return { kind: "invalid", reason };
  const found = counted();
  return found && { kind: "count", ...found };
}

/** `3/17`. */
export function placeWords({ index, total }: SearchPlace): string {
  return `${String(index)}/${String(total)}`;
}

/** A pattern and what goes with it for its case. */
export type Pattern = Pick<LastSearch, "pattern" | "typed" | "noSmartcase">;

/** A pattern as the person is shown it: as they typed it. */
export const patternShown = ({
  pattern,
  typed,
}: Pick<Pattern, "pattern" | "typed">): string => typed ?? pattern;

/** `wanted` where a command can search for it, or the error that says why not. */
export function checkedPattern<P extends Pattern>(
  wanted: P | undefined,
): P | EditorFailure {
  if (wanted === undefined) return { error: vimError.noPreviousPattern };
  const invalid = regexError(wanted.pattern);
  return invalid === undefined
    ? wanted
    : { error: vimError.pattern(patternShown(wanted), invalid) };
}

/** `typed`, or with nothing typed the last search. */
function wantedPattern(
  typed: string | Pattern | undefined,
  last: LastSearch | undefined,
): Pattern | undefined {
  const wanted = typeof typed === "string" ? { pattern: typed } : typed;
  return wanted === undefined || wanted.pattern === "" ? last : wanted;
}

/** What a command searches for: `typed`, or with nothing typed the last search, its case as it was. */
export function patternOf(
  ctx: { get<T>(ref: StateRef<T>): T },
  typed?: string | Pattern,
): Pattern | EditorFailure {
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
): Pattern | EditorFailure {
  const last = ctx.get(lastSearch);
  const wanted = wantedPattern(typed, last);
  if (wanted !== undefined)
    ctx.set(lastSearch, {
      pattern: wanted.pattern,
      typed: wanted.typed,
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
export function missedError(
  ctx: Pick<CommandContext, "option">,
  search: Pattern,
  backwards: boolean,
): EditorError {
  const pattern = patternShown(search);
  return ctx.option(wrapscan)
    ? vimError.notFound(pattern)
    : backwards
      ? vimError.notFoundToTheStart(pattern)
      : vimError.notFoundToTheEnd(pattern);
}

/** A cursor's search found nothing. One that stopped at the end fails for that cursor alone: the others go on. */
export function sayMissed(
  ctx: Pick<CommandContext, "option" | "error" | "message">,
  search: Pattern,
  backwards: boolean,
): void {
  const missed = missedError(ctx, search, backwards);
  if (ctx.option(wrapscan)) ctx.error(missed);
  else ctx.message(missed.words, missed.code);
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

/** `search` as it is run: its case by the options (`editor.ignore_case`, `editor.smart_case`). */
export function casedFor(
  ctx: Pick<CommandContext, "option">,
  { pattern, noSmartcase }: Pattern,
): CasedPattern {
  return {
    pattern,
    matchCase: patternMatchCase(
      pattern,
      ctx.option(ignorecase),
      ctx.option(smartcase) && noSmartcase !== true,
    ),
  };
}

/** A search line `pat/e+1` split into the pattern and the offset (`:help search-offset`). */
export function splitSearchOffset(
  text: string,
  delimiter: SearchKind,
): Pick<LastSearch, "pattern" | "offset"> {
  const r = new LineReader(text);
  const { text: pattern, closed } = r.pattern(delimiter);
  return { pattern, offset: closed ? text.slice(r.i) : undefined };
}

/** A search offset (`e`, `s-1`, `+2`, `b`), parsed. */
export interface SearchOffset {
  readonly kind: "line" | "start" | "end";
  readonly n: number;
}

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

/** The lines `span` of a buffer (all of them, unless said) as the patterns see them: joined, and where each starts. */
export class JoinedLines {
  readonly value: string;
  private readonly starts: number[] = [];

  constructor(
    lines: Lines,
    readonly span: LineSpan = allLines(lines),
  ) {
    const parts: string[] = [];
    let at = 0;
    for (let l = span.start; l <= span.end; l++) {
      const text = lines.getLineContent(l);
      this.starts.push(at);
      parts.push(text);
      at += text.length + 1;
    }
    this.value = parts.join("\n");
  }

  /** The offset `line` starts at. */
  startOf(line: number): number {
    return this.starts[line - this.span.start];
  }

  /** The offset of `line`'s end, before its line break. */
  endOf(line: number): number {
    return line < this.span.end
      ? this.startOf(line + 1) - 1
      : this.value.length;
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
    return past - 1 + this.span.start;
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
const onLine = (line: number, m: RegExpExecArray): Range =>
  rangeInLine(line, m.index + 1, m.index + m[0].length + 1);

/** A match of the joined text. */
const inText = (text: JoinedLines, m: RegExpExecArray): Range =>
  range(text.pos(m.index), text.pos(m.index + m[0].length));

/** Where the search looks next after index `i` of `s`: past one code point, so an empty match does not stall it. */
export function pastCharacter(s: string, i: number): number {
  const code = s.codePointAt(i);
  return i + (code !== undefined && code > 0xffff ? 2 : 1);
}

export interface FoundMatch {
  readonly match: Range;
  /** The search went around the end (or start) of the buffer. */
  readonly wrapped: boolean;
}

/**
 * The matches in `text` from `start` (a line's first column), as a search
 * goes through them: past the whole of each, so none is found inside
 * another, but no further than the next line's start (Vim's `cpoptions` c).
 */
function* walked(regex: RegExp, text: string, start: number) {
  for (let at = start; at <= text.length; ) {
    regex.lastIndex = at;
    const m = regex.exec(text);
    if (m === null) return;
    yield m;
    const lineEnd = text.indexOf("\n", m.index);
    const end = m.index + m[0].length;
    at =
      m[0] === ""
        ? pastCharacter(text, m.index)
        : lineEnd < 0
          ? end
          : Math.min(end, lineEnd + 1);
  }
}

/**
 * Where the cursor is on `match`: one at a line's end is on its last
 * character, so it is not after a cursor that is there already.
 */
export function onMatch(lines: Lines, match: Range): Pos {
  return clampPos(lines, rangeStart(match), "normal");
}

/**
 * The first match after `from` (strictly: one that starts at `from` is not
 * after it), or, backwards, the last one before it. With `wrap` the search
 * goes around the buffer, and a match at `from` is found last; without, it
 * stops at the end. `undefined` when there is none. `search`'s pattern must
 * compile (`regexError`).
 */
export function findMatch(
  lines: Lines,
  search: CasedPattern,
  from: Pos,
  backwards: boolean,
  wrap: boolean,
): FoundMatch | undefined {
  const regex = compiled(search);
  if (!mayCrossLines(search.pattern))
    return findInLines(lines, regex, from, backwards, wrap);
  const text = joinedLines(lines);
  const here = text.offset(from);
  const found = (m: RegExpExecArray, wrapped: boolean): FoundMatch => ({
    match: inText(text, m),
    wrapped,
  });

  if (!backwards) {
    const line = text.offset({ lineNumber: from.lineNumber, column: 1 });
    for (const m of walked(regex, text.value, line))
      if (comparePos(onMatch(lines, inText(text, m)), from) > 0)
        return found(m, false);
    if (!wrap) return undefined;
    for (const m of walked(regex, text.value, 0)) return found(m, true);
    return undefined;
  }

  let before: RegExpExecArray | undefined;
  let last: RegExpExecArray | undefined;
  for (const m of walked(regex, text.value, 0)) {
    if (m.index < here) before = m;
    last = m;
  }
  if (before) return found(before, false);
  if (!wrap) return undefined;
  return last && found(last, true);
}

/** The last match that starts at `pos` or before it, in the buffer as it is (no wrap). */
export function matchBegunBy(
  lines: Lines,
  search: CasedPattern,
  pos: Pos,
): Range | undefined {
  // `findMatch` looks strictly before an offset: one past `pos` is enough.
  const past = { lineNumber: pos.lineNumber, column: pos.column + 1 };
  return findMatch(lines, search, past, true, false)?.match;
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
  /** The first match on `line` that starts after `limit`. */
  const first = (line: number, limit: number) => {
    for (const m of walked(regex, lines.getLineContent(line), 0))
      if (onMatch(lines, onLine(line, m)).column - 1 > limit) return m;
    return undefined;
  };
  /** The last match on `line` that starts before `limit`. */
  const last = (line: number, limit: number) => {
    let found: RegExpExecArray | undefined;
    for (const m of walked(regex, lines.getLineContent(line), 0)) {
      if (m.index >= limit) break;
      found = m;
    }
    return found;
  };

  if (!backwards) {
    let m = first(from.lineNumber, from.column - 1);
    if (m) return match(from.lineNumber, m, false);
    for (let line = from.lineNumber + 1; line <= count; line++) {
      m = first(line, -1);
      if (m) return match(line, m, false);
    }
    if (!wrap) return undefined;
    for (let line = 1; line <= from.lineNumber; line++) {
      m = first(line, -1);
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
 * The matches of `search` on the lines `span`, in order, none overlapping
 * and none empty: what the highlights draw of the part of the buffer on
 * screen. A match that starts on an earlier line and
 * reaches into these is not among them. Its pattern must compile.
 */
export function matchesIn(
  lines: Lines,
  search: CasedPattern,
  span: LineSpan,
): Range[] {
  const regex = compiled(search);
  const out: Range[] = [];
  if (!mayCrossLines(search.pattern)) {
    for (let line = span.start; line <= span.end; line++) {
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
    span.end >= lines.getLineCount()
      ? text.value.length
      : text.offset({ lineNumber: span.end + 1, column: 1 });
  regex.lastIndex = text.offset({ lineNumber: span.start, column: 1 });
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

/** The lines of `lines` that have a match of `search`, an empty one too, in order. Its pattern must compile. */
export function matchingLines(lines: Lines, search: CasedPattern): number[] {
  const regex = compiled(search);
  const out: number[] = [];
  for (let line = 1; line <= lines.getLineCount(); line++) {
    regex.lastIndex = 0;
    if (regex.test(lines.getLineContent(line))) out.push(line);
  }
  return out;
}

/** `pos` moved `n` characters (graphemes), across line ends, stopping at the buffer's ends. */
export function moveChars(lines: Lines, pos: Pos, n: number): Pos {
  const walk = new TextWalk(lines);
  let at: At = { line: pos.lineNumber, col: pos.column - 1 };
  for (let left = Math.abs(n); left > 0; left--) {
    const next = { ...at };
    if ((n > 0 ? walk.incl(next) : walk.decl(next)) === -1) break;
    at = next;
  }
  return { lineNumber: at.line, column: at.col + 1 };
}
