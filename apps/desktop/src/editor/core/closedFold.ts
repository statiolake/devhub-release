/** A closed fold as Vim takes it, one line: to `j` `k`, a doubled operator's count, and every linewise target. */

import { lineEnd, type Lines } from "./buffer";
import type { MotionContext } from "./context";
import type { LineSpan } from "./lineSpans";
import type { View } from "./view";

/**
 * The lines shown as the one line `line` is on: those of the closed fold
 * over it (the outermost), else itself. From the window's rows, not the
 * list of folds, which is computed over the whole text after an edit.
 */
export function shownAsOne(
  view: Pick<View, "modelToView" | "viewLineRange" | "viewLineCount">,
  lines: Lines,
  line: number,
): LineSpan {
  const first = view.modelToView({ lineNumber: line, column: 1 }).viewLine;
  const start = view.viewLineRange(first).startLineNumber;
  const row = view.modelToView(lineEnd(lines, start)).viewLine;
  const end =
    row >= view.viewLineCount()
      ? lines.getLineCount()
      : view.viewLineRange(row + 1).startLineNumber - 1;
  return { start, end };
}

/**
 * The line `lines` below `from` (negative: above), as far as there are;
 * `undefined` when already on the edge line (Vim's `cursor_down`). A closed
 * fold is one line, its first.
 */
export function lineStep(
  ctx: Pick<MotionContext, "view" | "buffer">,
  from: number,
  lines: number,
): number | undefined {
  const foldAt = (line: number) => shownAsOne(ctx.view, ctx.buffer, line);
  const last = ctx.buffer.getLineCount();
  let to = from;
  for (let n = Math.abs(lines); n > 0; n--) {
    const next = lines > 0 ? foldAt(to).end + 1 : foldAt(to).start - 1;
    if (next < 1 || next > last) break;
    to = next;
  }
  to = foldAt(to).start;
  return to === from ? undefined : to;
}
