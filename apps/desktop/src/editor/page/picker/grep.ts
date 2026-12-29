/**
 * Live grep: the query as a Neovim
 * grep picker reads it, the matches as picker items, and the result
 * list `picker:send` sends a whole grep to. Pure: `pickers.ts` runs the search.
 *
 * - **The query**: `pattern -- -g glob`. What comes before the first
 *   ` -- ` (blanks around it) is the pattern, as typed; after it, `-g glob`
 *   or `--glob glob` names the files (`lib/grep.lua`'s `parse_input`). A
 *   query with no ` -- ` is all pattern. The pattern is ripgrep's regex,
 *   smart case, by the rule of the Editor's own search
 *   (`patternMatchCase`): a letter of an escape (`\W`) does not count.
 * - **A match** comes as `rg --vimgrep` gives it: a 1-based *byte* column
 *   of the line's UTF-8. It becomes a UTF-16 column (the Editor's) here,
 *   once (`matchPlace`), and its length is found by running the pattern again as a
 *   JavaScript regex at that column (smart case as ripgrep's); a pattern
 *   JavaScript does not read leaves the length 0: the row and the preview
 *   then mark nothing but the line.
 * - **The result list** (`picker:send`) is a read-only buffer of the matches'
 *   lines (`editor/core/listLine.ts`), as Neovim's quickfix list is fed;
 *   `<CR>` on one opens its file at the match.
 */

import type {
  EditorGrepMatchWire,
  EditorSearchRequestWire,
} from "../../../ipc/editorFiles";
import type { ListedPlace } from "../../core/listLine";
import { machineFile } from "../../../model/workspaceFile";
import { patternMatchCase } from "../../core/search";
import { indentOf } from "../../core/text";
import type { FoundItem } from "./model";

/** What a grep is typed to look for, of what a search is asked. */
export type GrepQuery = Pick<
  Extract<EditorSearchRequestWire, { readonly kind: "grep" }>,
  "pattern" | "glob"
>;

/** `pattern -- -g glob`, as `lib/grep.lua`'s `parse_input` reads it. */
export function parseGrepQuery(input: string): GrepQuery {
  const split = /^(.*?)\s+--\s+(.+)$/su.exec(input);
  if (split === null) return { pattern: input };
  const [, pattern, options] = split;
  const glob =
    /-g\s+(\S+)/u.exec(options)?.[1] ?? /--glob\s+(\S+)/u.exec(options)?.[1];
  return glob === undefined ? { pattern } : { pattern, glob };
}

/** `query` as it is typed: `parseGrepQuery` reads it back. */
export function grepQueryText({ pattern, glob }: GrepQuery): string {
  return glob === undefined ? pattern : `${pattern} -- -g ${glob}`;
}

/** The UTF-16 index in `text` of UTF-8 byte offset `byte` (clamped to the text). */
export function utf16Index(text: string, byte: number): number {
  let bytes = 0;
  let i = 0;
  while (i < text.length && bytes < byte) {
    const code = text.codePointAt(i) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    i += code > 0xffff ? 2 : 1;
  }
  return i;
}

/** The pattern as a JavaScript regex, sticky, smart case; `undefined` when JavaScript does not read it. */
export function matcher(pattern: string): RegExp | undefined {
  const caseless = !patternMatchCase(pattern, true, true);
  try {
    return new RegExp(pattern, caseless ? "iuy" : "uy");
  } catch {
    try {
      return new RegExp(pattern, caseless ? "iy" : "y");
    } catch {
      return undefined;
    }
  }
}

/** Where a match is, in the Editor's column. */
export function matchPlace(match: EditorGrepMatchWire): ListedPlace {
  return {
    // ripgrep runs on the machine.
    file: machineFile(match.path),
    line: match.line,
    column: utf16Index(match.text, match.column - 1) + 1,
  };
}

/** One match of the grep as a picker item: UTF-16 columns, and the match's length when it is found again. */
export function matchItem(
  match: EditorGrepMatchWire,
  regex: RegExp | undefined,
): Extract<FoundItem, { kind: "match" }> {
  const place = matchPlace(match);
  let length = 0;
  if (regex) {
    regex.lastIndex = place.column - 1;
    const found = regex.exec(match.text);
    if (found !== null) length = found[0].length;
  }
  return {
    kind: "match",
    path: match.path,
    line: place.line,
    column: place.column,
    length,
    text: match.text,
  };
}

/** `matches` by path (a folder's files together), line and column: they come as they are found. */
export function inOrder<
  T extends Pick<EditorGrepMatchWire, "path" | "line" | "column">,
>(matches: readonly T[]): readonly T[] {
  // A `/` before every other character: `a/x` before `a-b`.
  const key = (path: string) => path.replaceAll("/", "\0");
  return matches
    .map((match) => ({ match, key: key(match.path) }))
    .sort((a, b) =>
      a.key < b.key
        ? -1
        : a.key > b.key
          ? 1
          : a.match.line - b.match.line || a.match.column - b.match.column,
    )
    .map(({ match }) => match);
}

/**
 * The part of a long line a row shows: from a little before the match, so
 * the match is in view, leading blanks dropped. `offset` is where the shown
 * text starts in the line (UTF-16), `clipped` whether something before it
 * was left out.
 */
export function rowExcerpt(
  text: string,
  column: number,
  before = 24,
): {
  readonly text: string;
  readonly offset: number;
  readonly clipped: boolean;
} {
  const indent = indentOf(text).length;
  const matchAt = column - 1;
  let offset = Math.max(indent, matchAt - before);
  if (offset > matchAt) offset = matchAt;
  // Never inside a surrogate pair.
  if (offset > 0 && /[\uDC00-\uDFFF]/u.test(text[offset] ?? "")) offset -= 1;
  return {
    text: text.slice(offset),
    offset,
    clipped: offset > indent,
  };
}
