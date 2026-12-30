import type { SourceLocation } from "./amounts.js";

/**
 * A place in a file: the caret at a 1-based line and column, and with an
 * `end` the text from there to it selected (a column past its line's end is
 * the line's end).
 */
export interface FilePlace extends SourceLocation {
  readonly end?: SourceLocation;
}

export const linesSelected = (from: number, to: number): FilePlace => ({
  line: from,
  column: 1,
  end: { line: to, column: Number.MAX_SAFE_INTEGER },
});

/**
 * `path` is absolute, on the Workspace's machine. Without a `column`, the
 * line's first.
 */
export interface EditorFileAt extends Partial<FilePlace> {
  readonly path: string;
}
