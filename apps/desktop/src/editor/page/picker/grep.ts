/**
 * Live grep's query, its matches as picker items and as lines of a result list.
 * Pure: `pickers.ts` runs the search.
 *
 * The query is a Neovim grep picker's: `pattern -- -g glob` (or `--glob glob`),
 * all pattern with no ` -- `. The pattern is ripgrep's regex, smart case as the
 * Editor's own search.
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

export type GrepQuery = Pick<
  Extract<EditorSearchRequestWire, { readonly kind: "grep" }>,
  "pattern" | "glob"
>;

export function parseGrepQuery(input: string): GrepQuery {
  const split = /^(.*?)\s+--\s+(.+)$/su.exec(input);
  if (split === null) return { pattern: input };
  const [, pattern, options] = split;
  const glob =
    /-g\s+(\S+)/u.exec(options)?.[1] ?? /--glob\s+(\S+)/u.exec(options)?.[1];
  return glob === undefined ? { pattern } : { pattern, glob };
}

/** What `parseGrepQuery` reads back. */
export function grepQueryText({ pattern, glob }: GrepQuery): string {
  return glob === undefined ? pattern : `${pattern} -- -g ${glob}`;
}

/** The UTF-16 index in `text` of UTF-8 byte offset `byte`, clamped to the text. */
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

/** Sticky and smart case; `undefined` when JavaScript does not read the pattern. */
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

/** `rg --vimgrep` counts a column in bytes of UTF-8, the Editor in UTF-16. */
export function matchPlace(match: EditorGrepMatchWire): ListedPlace {
  return {
    file: machineFile(match.path),
    line: match.line,
    column: utf16Index(match.text, match.column - 1) + 1,
  };
}

/**
 * `length` is found by running the pattern again at the match's column; 0 where
 * JavaScript finds none, and then only the line is marked.
 */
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

/**
 * By path (a folder's files together), line and column: they come as they are
 * found.
 */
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
 * The part of a long line a row shows: from a little before the match, so the
 * match is in view. `offset` is where it starts in the line (UTF-16), `clipped`
 * whether more than blanks was left out before it.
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
