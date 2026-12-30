import type { Pos, Range } from "../../../../packages/extension-api/devhub.js";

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

export function rangeStart(r: Range): Pos {
  return { lineNumber: r.startLineNumber, column: r.startColumn };
}

export function rangeEnd(r: Range): Pos {
  return { lineNumber: r.endLineNumber, column: r.endColumn };
}
