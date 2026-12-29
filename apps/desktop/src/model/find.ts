/**
 * What finding text means, the same in every page the find bar searches
 * (`shell/find/FindBar.tsx`): how a query is compared, wherever its text is
 * read (a drawn document, a terminal's rows in the pty host).
 */
import { splitsPair } from "./splitsPair.js";

/** The longest one slice of a search runs, in milliseconds, before what else its process does goes on. */
export const SEARCH_SLICE_MS = 4;

/** The find bar's switches. */
export interface FindOptions {
  readonly caseSensitive: boolean;
  /** Only where the query stands alone, no letter, digit or `_` against it. */
  readonly word: boolean;
}

/** What is searched for: the words of the find bar's field, and its switches. */
export interface Search extends FindOptions {
  readonly query: string;
}

export const NOTHING_SEARCHED: Search = {
  query: "",
  caseSensitive: false,
  word: false,
};

/** What a search found so far. */
export interface FindStatus {
  /** How many matches are found: all of them once `complete`. */
  readonly total: number;
  /** Which of them is current, from 0, from the top. */
  readonly current: number | undefined;
  readonly complete: boolean;
}

/** Nothing searched. */
export const NOTHING_FOUND: FindStatus = {
  total: 0,
  current: undefined,
  complete: true,
};

/**
 * The text in lower case, character for character: one whose lower case is
 * longer (`İ`) is kept as it is, so an offset in the folded text is the same
 * offset in the text.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let folded = "";
  for (const character of text) {
    const each = character.toLowerCase();
    folded += each.length === character.length ? each : character;
  }
  return folded;
}

const WORD = /[\p{L}\p{M}\p{N}_]/u;

/** The character that ends before `offset`. */
function before(text: string, offset: number): string {
  if (offset <= 0) return "";
  return text.slice(offset - (splitsPair(text, offset - 1) ? 2 : 1), offset);
}

/** The character that starts at `offset`. */
function at(text: string, offset: number): string {
  const point = text.codePointAt(offset);
  return point === undefined ? "" : String.fromCodePoint(point);
}

/** Whether the match of `length` at `offset` stands alone as a word. */
export function isWholeWord(
  text: string,
  offset: number,
  length: number,
): boolean {
  const joined = (left: string, right: string) =>
    WORD.test(left) && WORD.test(right);
  const end = offset + length;
  return (
    !joined(before(text, offset), at(text, offset)) &&
    !joined(before(text, end), at(text, end))
  );
}

/**
 * Where `query` is in `text`, from `from` on, one after another without
 * overlapping. `query` is folded already when case does not count, and
 * `text` with it.
 */
export function nextMatch(
  text: string,
  query: string,
  word: boolean,
  from: number,
): number {
  let found = text.indexOf(query, from);
  while (word && found >= 0 && !isWholeWord(text, found, query.length))
    found = text.indexOf(query, found + 1);
  return found;
}
