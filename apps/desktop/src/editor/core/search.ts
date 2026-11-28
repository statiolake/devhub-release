/**
 * Searching the buffer (`docs/editor.md` "Search"): the engine's own search,
 * run over the `TextBuffer`, with no find widget to agree with. Pure
 * functions and the state the search commands share; the commands are
 * `motions/search.ts`'s, and `*` `#` `gn` `:s` `:g` and the highlights read
 * and write the same last search.
 *
 * Patterns are JavaScript regular expressions (flags `m` and `u`, plus `i`
 * unless the case matters); `\n` matches across lines. 'ignorecase' and
 * 'smartcase' decide the case (`patternMatchCase`).
 */

import type { Lines } from "./buffer";
import { defineState } from "./registry";
import { graphemes } from "./text";
import type { Pos } from "./types";

/** The last search pattern, what `n` `N` `//` `:s//` `gn` search for. */
export interface LastSearch {
  readonly pattern: string;
  /** `?` (and so `n` goes backward). */
  readonly backwards: boolean;
  /** The offset typed after the pattern (`e+1`), or `undefined`. */
  readonly offset: string | undefined;
  /**
   * 'smartcase' is not used for it, nor for `n` `N` after it (`*` `#` `gd`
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

const HISTORY_SIZE = 100;

/** `history` with `text` last: an earlier copy goes, the oldest is dropped past 100; `""` adds nothing. */
export function pushHistory(
  history: readonly string[],
  text: string,
): readonly string[] {
  if (text === "") return history;
  const next = [...history.filter((h) => h !== text), text];
  return next.length > HISTORY_SIZE
    ? next.slice(next.length - HISTORY_SIZE)
    : next;
}

/** Why a JavaScript regular expression does not compile, or `undefined`. */
export function regexError(pattern: string): string | undefined {
  try {
    new RegExp(pattern, "gmu");
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Whether a pattern matches case ('ignorecase', 'smartcase'): with
 * 'smartcase' an uppercase letter in the pattern makes it match case; the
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

/** Whether the last search matches case, by the options ('ignorecase', 'smartcase'). */
export function searchMatchCase(
  search: LastSearch,
  ignorecase: boolean,
  smartcase: boolean,
): boolean {
  return patternMatchCase(
    search.pattern,
    ignorecase,
    smartcase && search.noSmartcase !== true,
  );
}

/** A search line `pat/e+1` split into the pattern and the offset (`:help search-offset`). */
export function splitSearchOffset(
  text: string,
  delimiter: "/" | "?",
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

/** The text as the patterns see it, and where each line starts in it. */
class Text {
  readonly value: string;
  private readonly starts: number[] = [];

  constructor(lines: Lines) {
    const parts: string[] = [];
    let at = 0;
    for (let l = 1; l <= lines.getLineCount(); l++) {
      const text = lines.getLineContent(l);
      this.starts.push(at);
      parts.push(text);
      at += text.length + 1;
    }
    this.value = parts.join("\n");
  }

  offset(p: Pos): number {
    return this.starts[p.lineNumber - 1] + p.column - 1;
  }

  pos(offset: number): Pos {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { lineNumber: lo + 1, column: offset - this.starts[lo] + 1 };
  }
}

export interface Match {
  readonly start: Pos;
  /** Exclusive. */
  readonly end: Pos;
}

export interface Found {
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
): Found | undefined {
  const text = new Text(lines);
  const regex = new RegExp(pattern, matchCase ? "gmu" : "gimu");
  const here = text.offset(from);
  const at = (index: number): number => {
    // the next place to look: an empty match must not stall the scan
    const code = text.value.codePointAt(index);
    return index + (code !== undefined && code > 0xffff ? 2 : 1);
  };
  const found = (m: RegExpExecArray, wrapped: boolean): Found => ({
    match: {
      start: text.pos(m.index),
      end: text.pos(m.index + m[0].length),
    },
    wrapped,
  });

  if (!backwards) {
    regex.lastIndex = at(here);
    const after = regex.exec(text.value);
    if (after) return found(after, false);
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
    regex.lastIndex = at(m.index);
  }
  if (before) return found(before, false);
  if (!wrap) return undefined;
  return last && found(last, true);
}

/** `pos` moved `n` characters (graphemes), across line ends, stopping at the buffer's ends. */
export function moveChars(lines: Lines, pos: Pos, n: number): Pos {
  let { lineNumber, column } = pos;
  const lastLine = lines.getLineCount();
  for (let step = n; step !== 0; ) {
    const text = lines.getLineContent(lineNumber);
    const units = graphemes(text);
    if (step > 0) {
      const next = units.find((g) => g.index >= column);
      if (next !== undefined && next.index > column - 1) {
        column = next.index + 1;
        step--;
      } else if (lineNumber < lastLine) {
        lineNumber++;
        column = 1;
        step--;
      } else {
        break;
      }
    } else {
      const before = units.filter((g) => g.index < column - 1);
      if (before.length > 0) {
        column = before[before.length - 1].index + 1;
        step++;
      } else if (lineNumber > 1) {
        lineNumber--;
        column = lines.getLineContent(lineNumber).length + 1;
        step++;
      } else {
        break;
      }
    }
  }
  return { lineNumber, column };
}
