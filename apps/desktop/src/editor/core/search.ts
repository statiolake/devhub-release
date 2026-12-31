/**
 * Searching the buffer (`docs/editor.md` "Search"): pure functions, and the
 * state the search commands share.
 */

import { ok, refused, type Result } from "../../model/result";
import { LineReader } from "../../model/lineHead";
import { firstHolding } from "../../model/firstHolding";
import { TextWalk, atOf, posOf } from "./textWalk";
import type { SearchKind } from "./cmdline";
import { failureText } from "../../model/failure";
import { pushHistory } from "../../model/lineHistory";
import { vimError, type EditorError } from "../../model/vimErrors";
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

/** Oldest first, without the delimiter. */
export const searchHistory = defineState<readonly string[]>({
  id: "search.history",
  scope: "engine",
  init: () => [],
});

export function regexError(pattern: string): string | undefined {
  try {
    new RegExp(pattern, "u");
    return undefined;
  } catch (e) {
    return failureText(e);
  }
}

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
    read(pattern).source,
    `${finds === "each" ? "gm" : ""}${matchCase ? "" : "i"}u`,
  );
}

/** `index` is 0 before the first match. */
export interface SearchPlace {
  readonly index: number;
  readonly total: number;
}

export interface SearchCount extends SearchPlace {
  readonly pattern: string;
}

export type TypedCount =
  | ({ readonly kind: "count" } & SearchPlace)
  | { readonly kind: "invalid"; readonly reason: string };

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

export function placeWords({ index, total }: SearchPlace): string {
  return `${String(index)}/${String(total)}`;
}

export type Pattern = Pick<LastSearch, "pattern" | "typed" | "noSmartcase">;

export const patternShown = ({
  pattern,
  typed,
}: Pick<Pattern, "pattern" | "typed">): string => typed ?? pattern;

export function checkedPattern<P extends Pattern>(
  wanted: P | undefined,
): Result<P, EditorError> {
  if (wanted === undefined) return refused(vimError.noPreviousPattern);
  const invalid = regexError(wanted.pattern);
  return invalid === undefined
    ? ok(wanted)
    : refused(vimError.pattern(patternShown(wanted), invalid));
}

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
): Result<Pattern, EditorError> {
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
): Result<Pattern, EditorError> {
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

export function parseOffset(offset: string): SearchOffset | undefined {
  const m = /^([esb]?)([+-]?)(\d*)$/u.exec(offset);
  if (!m) return undefined;
  const [, kind, sign, digits] = m;
  const magnitude = digits === "" ? (sign === "" ? 0 : 1) : Number(digits);
  const n = sign === "-" ? -magnitude : magnitude;
  if (kind === "") return { kind: "line", n };
  return { kind: kind === "e" ? "end" : "start", n };
}

/** A line break by name: `\n`, `\cJ`, its code, or itself. */
const NAMED_BREAK = /^(?:\n|\\(?:n|c[Jj]|x0[aA]|u000[aA]|u\{0*[aA]\}))/u;
/** An escape for characters among which a line break may be. */
const WIDE_ESCAPE = /^\\(?:[sDW]|[pP]\{[^}]*\})/u;

/**
 * `pattern` as it is searched for, and whether it may match across lines. It
 * may where it names the line break (`\n`), as in Neovim and VS Code; what
 * only holds one among others (`\s` `\W` `\D` `[^x]`) stays in its line, so
 * `:%s/\s+$//` joins no lines.
 */
function read(pattern: string): { source: string; crosses: boolean } {
  let source = "";
  let crosses = false;
  for (let i = 0; i < pattern.length; ) {
    const rest = pattern.slice(i, i + 80);
    let one = NAMED_BREAK.exec(rest)?.[0];
    let wide = false;
    if (one !== undefined) crosses = true;
    else if (pattern[i] === "[") {
      let end = i + 1;
      let named = false;
      while (end < pattern.length && pattern[end] !== "]") {
        named ||= NAMED_BREAK.test(pattern.slice(end, end + 12));
        end += pattern[end] === "\\" ? 2 : 1;
      }
      one = pattern.slice(i, end + 1);
      if (named) crosses = true;
      else wide = /^\[\^|\\|[\0-\t]-/u.test(one);
    } else if (pattern[i] === "\\") {
      const escape = WIDE_ESCAPE.exec(rest)?.[0];
      wide = escape !== undefined;
      one = escape ?? pattern.slice(i, i + 2);
    }
    one ??= pattern[i];
    source += wide ? `(?:(?!\\n)${one})` : one;
    i += one.length;
  }
  return { source, crosses };
}

/**
 * Whether `pattern` may match a line break (`read`). One that may not is
 * searched line by line (`findMatch`, `matchesIn`), with the same matches as
 * over the whole text: `^` `$` `\b` and the lookarounds see a line's ends as
 * they see them around its `\n`.
 */
export const mayCrossLines = (pattern: string): boolean =>
  read(pattern).crosses;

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

interface Versioned {
  getVersionId(): number;
}

const texts = new WeakMap<Lines, { version: number; text: JoinedLines }>();

/** Joined once per version of a buffer that has versions. */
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

const onLine = (line: number, m: RegExpExecArray): Range =>
  rangeInLine(line, m.index + 1, m.index + m[0].length + 1);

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
  const first = (line: number, limit: number) => {
    for (const m of walked(regex, lines.getLineContent(line), 0))
      if (onMatch(lines, onLine(line, m)).column - 1 > limit) return m;
    return undefined;
  };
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
  let at = atOf(pos);
  for (let left = Math.abs(n); left > 0; left--) {
    const next = { ...at };
    if ((n > 0 ? walk.incl(next) : walk.decl(next)) === -1) break;
    at = next;
  }
  return posOf(at);
}
