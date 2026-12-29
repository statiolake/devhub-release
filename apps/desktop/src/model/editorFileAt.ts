import type { SourceLocation } from "./configError.js"; /**
 * A file, by its absolute path on the Workspace's machine, and where in it:
 * the cursor at a 1-based line and column, and with an `end` the text from
 * there to it selected (a column past its line's end is the line's end).
 */
export interface EditorFileAt {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly end?: SourceLocation;
}
