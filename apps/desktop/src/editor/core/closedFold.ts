/** A closed fold as Vim takes it, one line: to `j` `k`, a doubled operator's count, and every linewise target. */

import type { TextBuffer } from "./buffer";
import type { View } from "./view";

/**
 * The lines shown as the one line `line` is on: those of the closed fold
 * over it (the outermost), else itself. From the window's rows, not the
 * list of folds, which is computed over the whole text after an edit.
 */
export function shownAsOne(
  view: Pick<View, "modelToView" | "viewLineRange" | "viewLineCount">,
  lines: Pick<TextBuffer, "getLineCount" | "getLineMaxColumn">,
  line: number,
): { readonly startLine: number; readonly endLine: number } {
  const first = view.modelToView({ lineNumber: line, column: 1 }).viewLine;
  const startLine = view.viewLineRange(first).startLineNumber;
  const row = view.modelToView({
    lineNumber: startLine,
    column: lines.getLineMaxColumn(startLine),
  }).viewLine;
  const endLine =
    row >= view.viewLineCount()
      ? lines.getLineCount()
      : view.viewLineRange(row + 1).startLineNumber - 1;
  return { startLine, endLine };
}
