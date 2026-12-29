import type { Pos, Range } from "../../../../packages/extension-api/devhub.js";

/** From `startColumn` to `endColumn` of one line. */
export function rangeInLine(
  lineNumber: number,
  startColumn: number,
  endColumn: number,
): Range {
  return {
    startLineNumber: lineNumber,
    startColumn,
    endLineNumber: lineNumber,
    endColumn,
  };
}

/** Where `r` begins. */
export function rangeStart(r: Range): Pos {
  return { lineNumber: r.startLineNumber, column: r.startColumn };
}

/** Where `r` ends. */
export function rangeEnd(r: Range): Pos {
  return { lineNumber: r.endLineNumber, column: r.endColumn };
}
