/**
 * A TOML document read: what it says, and where in its text each key, block
 * and entry is, with the comments that are its own.
 */

import { isRecord } from "./record.js";
import { parseTOML, getStaticTOMLValue, type AST } from "toml-eslint-parser";
import { failureText } from "./failure.js";
import { TomlSyntaxError } from "./tomlValue.js";
import type { TomlPath } from "./tomlPath.js";

/** A document read: its text, where everything in it is, and what it says. */
export interface TomlDocument {
  readonly source: string;
  readonly ast: AST.TOMLProgram;
  readonly value: Record<string, unknown>;
}

/** Read a document. The only parser in this codebase. */
export function parseTomlDocument(source: string): TomlDocument {
  let ast: AST.TOMLProgram;
  try {
    ast = parseTOML(source);
  } catch (error) {
    const location = error as { lineNumber?: number; column?: number };
    throw new TomlSyntaxError(
      failureText(error),
      location.lineNumber,
      // The parser counts columns from 0, a person from 1, as they do lines.
      location.column === undefined ? undefined : location.column + 1,
    );
  }
  const value = getStaticTOMLValue(ast);
  if (!isRecord(value)) {
    throw new TomlSyntaxError("the document is not a table");
  }
  return { source, ast, value: value as Record<string, unknown> };
}

/** What a document says. */
export function parseTomlValue(source: string): Record<string, unknown> {
  return parseTomlDocument(source).value;
}

/**
 * The lists of a document written as `[[blocks]]`, out of `value`, what it
 * says. Such a list is its entries: one written `key = [ … ]` is a key, which
 * is there without any.
 */
export function blockLists(
  source: string,
  value: Readonly<Record<string, unknown>>,
): ReadonlySet<unknown> {
  return new Set(
    parseTomlDocument(source).ast.body[0].body.flatMap((node) =>
      node.type === "TOMLTable" && node.kind === "array"
        ? [
            node.resolvedKey
              .slice(0, -1)
              .reduce<unknown>(
                (holder, step) =>
                  (holder as Record<string | number, unknown>)[step],
                value,
              ),
          ]
        : [],
    ),
  );
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The path of the `key = value` of the table at `path`. */
export function pathOf(path: TomlPath, pair: AST.TOMLKeyValue): TomlPath {
  return [
    ...path,
    ...pair.key.keys.map((part) =>
      part.type === "TOMLBare" ? part.name : part.value,
    ),
  ];
}

/** The end of the line `at` is on, its newline included. */
export function lineEnd(source: string, at: number): number {
  const end = source.indexOf("\n", at);
  return end === -1 ? source.length : end + 1;
}

/** The start of the line `at` is on. */
function lineStart(source: string, at: number): number {
  return source.lastIndexOf("\n", at - 1) + 1;
}

/**
 * The line a key-value pair occupies, including its newline and any comment
 * that sits after it on that line — deleting the pair must not leave the
 * comment behind explaining a key that is gone.
 */
export function lineSpan(source: string, node: AST.TOMLKeyValue): Span {
  return {
    start: lineStart(source, node.range[0]),
    end: lineEnd(source, node.range[1]),
  };
}

/** The end of the line `at` is on, its newline included, if only blanks and a comment are left of it; else `at`. */
function restOfLine(source: string, at: number): number {
  const [rest = ""] =
    /^[ \t]*(?:#[^\n]*|\r)?(?:\n|$)/u.exec(source.slice(at)) ?? [];
  return at + rest.length;
}

/**
 * A whole `[table]` or `[[table]]` block: the heading line, what is under it,
 * and the comment lines written immediately above it.
 *
 * The comment goes for the same reason a removed key's trailing comment goes —
 * a comment left explaining a heading that is gone is worse than no comment,
 * because it describes something the file no longer says. "Immediately above"
 * is the whole of the rule: a run of comment lines touching the heading is
 * about the heading, and a blank line between them is somebody saying it is
 * not.
 */
export function blockSpan(source: string, table: AST.TOMLTable): Span {
  let start = lineStart(source, table.range[0]);
  while (start > 0) {
    const above = lineStart(source, start - 1);
    if (!source.slice(above, start).trimStart().startsWith("#")) break;
    start = above;
  }
  let end = lineEnd(source, table.range[1]);
  // Take the blank line that separated it from the next block, so removing a
  // block does not leave a widening gap behind.
  while (source[end] === "\n") end += 1;
  return { start, end };
}

/**
 * An entry between two brackets: its value, and the text around it that is
 * its own: the comment lines touching it from above, its comma, and the
 * comment after it on its line. `start` to `end` is all of that.
 */
interface Entry extends Span {
  /** What is above it and not its own: up to the last blank line. */
  readonly apart: string;
  readonly own: string;
  readonly value: string;
  readonly gap: string;
  readonly rest: string;
  readonly hasComma: boolean;
}

/** What is between the brackets of an array or an inline table: after the first one, each entry, before the last one. */
export function entriesIn(
  source: string,
  node: AST.TOMLArray | AST.TOMLInlineTable,
): {
  readonly head: string;
  readonly entries: readonly Entry[];
  readonly tail: string;
} {
  const nodes = node.type === "TOMLArray" ? node.elements : node.body;
  const closing = node.range[1] - 1;

  let at = restOfLine(source, node.range[0] + 1);
  if (nodes.length === 0)
    at =
      closing - (/[ \t]*$/u.exec(source.slice(at, closing))?.[0].length ?? 0);
  const head = source.slice(node.range[0], at);
  const entries = nodes.map((one) => {
    const lead = source.slice(at, one.range[0]);
    // The comma, past blanks and comments.
    const [gap = ""] =
      /^(?:[ \t\r\n]|#[^\n]*)*(?=,)/u.exec(source.slice(one.range[1])) ?? [];
    const comma = one.range[1] + gap.length;
    const hasComma = source[comma] === ",";
    const end = restOfLine(source, hasComma ? comma + 1 : one.range[1]);
    const [apart = ""] = /^[^]*\n[ \t\r]*\n|^[ \t\r]*\n/u.exec(lead) ?? [];
    const entry = {
      start: at + apart.length,
      end,
      apart,
      own: lead.slice(apart.length),
      value: source.slice(...one.range),
      gap: hasComma ? gap : "",
      rest: source.slice(hasComma ? comma + 1 : one.range[1], end),
      hasComma,
    };
    at = end;
    return entry;
  });
  return { head, entries, tail: source.slice(at, closing) };
}

/** The entries `value` has; none when it is no list. */
export function listEntries(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
