/**
 * The repository's documents, read for a test that holds one to what the code
 * declares: a document by its path from the top, a section by its heading, a
 * table's rows by its first columns.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Every file git tracks and that is there, by its path from the top. */
export function trackedFiles(): readonly string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) => path !== "" && existsSync(join(REPO, path)));
}

/**
 * Whether `path` is a document that says what is: a decision record says
 * what was so when it was written, and is not written over.
 */
export function isDocument(path: string): boolean {
  return (
    /^(?:docs\/.*|[^/]+)\.md$/u.test(path) &&
    !path.startsWith("docs/decisions/")
  );
}

/** What the file at `path` says. */
export function textAt(path: string): string {
  return readFileSync(join(REPO, path), "utf8");
}

/** The document at `path` from the line `heading` on. */
export function under(path: string, heading: string): string {
  const text = textAt(path);
  const at = text.indexOf(`\n${heading}\n`);
  if (at < 0) throw new Error(`${path}: no heading "${heading}"`);
  return text.slice(at + 1);
}

/** The rows, by cell, of the first table under `heading` whose columns begin with `columns`. */
export function table(
  path: string,
  heading: string,
  ...columns: readonly string[]
): readonly (readonly string[])[] {
  const lines = under(path, heading).split("\n");
  const cells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
  const head = lines.findIndex(
    (line) =>
      line.startsWith("|") &&
      columns.every((column, at) => cells(line)[at] === column),
  );
  if (head < 0) throw new Error(`${path}: no table "${columns.join(" | ")}"`);
  const rows = lines.slice(head + 2);
  return rows
    .slice(
      0,
      rows.findIndex((line) => !line.startsWith("|")),
    )
    .map(cells);
}

/** What a cell has in backquotes. */
export const coded = (cell: string): string[] =>
  [...cell.matchAll(/`([^`]+)`/gu)].map((match) => match[1]!);
