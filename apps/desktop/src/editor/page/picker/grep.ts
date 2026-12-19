/**
 * Live grep (`docs/editor-tasks.md` P2): the query as the dotfiles'
 * `lib/grep.lua` reads it, P0's matches as picker items, and the result
 * list `picker:send` sends a whole grep to. Pure: `pickers.ts` runs the search.
 *
 * - **The query**: `pattern -- -g glob`. What comes before the first
 *   ` -- ` (blanks around it) is the pattern, as typed; after it, `-g glob`
 *   or `--glob glob` names the files (`lib/grep.lua`'s `parse_input`). A
 *   query with no ` -- ` is all pattern. The pattern is ripgrep's regex,
 *   smart case (P0).
 * - **A match** comes as `rg --vimgrep` gives it: a 1-based *byte* column
 *   of the line's UTF-8. It becomes UTF-16 columns (Monaco's, the picker's)
 *   here, and its length is found by running the pattern again as a
 *   JavaScript regex at that column (smart case as ripgrep's); a pattern
 *   JavaScript does not read leaves the length 0: the row and the preview
 *   then mark nothing but the line.
 * - **The result list** (`picker:send`) is a read-only buffer of `rg --vimgrep`
 *   lines, `path:line:column:text`, as the dotfiles' quickfix list was fed;
 *   `<CR>` on one opens its file at the match (`resultLine`).
 */

import type { EditorGrepMatchWire } from "../../../ipc/contract";
import type { PickerItem } from "./model";

export interface GrepQuery {
  readonly pattern: string;
  readonly glob?: string;
}

/** `pattern -- -g glob`, as `lib/grep.lua`'s `parse_input` reads it. */
export function parseGrepQuery(input: string): GrepQuery {
  const split = /^(.*?)\s+--\s+(.+)$/su.exec(input);
  if (split === null) return { pattern: input };
  const [, pattern, options] = split;
  const glob =
    /-g\s+(\S+)/u.exec(options)?.[1] ?? /--glob\s+(\S+)/u.exec(options)?.[1];
  return glob === undefined ? { pattern } : { pattern, glob };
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
  const caseless = !/\p{Lu}/u.test(pattern);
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

/** One match of P0's grep as a picker item: UTF-16 columns, and the match's length when it is found again. */
export function matchItem(
  match: EditorGrepMatchWire,
  regex: RegExp | undefined,
): Extract<PickerItem, { kind: "match" }> {
  const start = utf16Index(match.text, match.column - 1);
  let length = 0;
  if (regex) {
    regex.lastIndex = start;
    const found = regex.exec(match.text);
    if (found !== null) length = found[0].length;
  }
  return {
    kind: "match",
    path: match.path,
    line: match.line,
    column: start + 1,
    length,
    text: match.text,
  };
}

/** The result list's text: one `rg --vimgrep` line per match. */
export function resultListText(
  matches: readonly EditorGrepMatchWire[],
): string {
  return matches
    .map(
      (m) =>
        `${m.path}:${String(m.line)}:${String(m.column)}:${m.text.replace(/\r?\n$/u, "")}`,
    )
    .join("\n");
}

/** A line of the result list: where `<CR>` on it goes (UTF-16 column), or `undefined`. */
export function resultLine(
  line: string,
):
  | { readonly path: string; readonly line: number; readonly column: number }
  | undefined {
  const m = /^(.*?):(\d+):(\d+):(.*)$/su.exec(line);
  if (m === null) return undefined;
  const [, path, lineNumber, byteColumn, text] = m;
  return {
    path,
    line: Number(lineNumber),
    column: utf16Index(text, Number(byteColumn) - 1) + 1,
  };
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
  const indent = /^\s*/u.exec(text)?.[0].length ?? 0;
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
