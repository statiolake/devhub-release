/**
 * Paragraph objects (`:help ip`, `ap`), a port of Vim's `current_par`: a
 * paragraph is a run of lines with text (a line that starts one, an nroff
 * macro say, begins another: `textWalk.ts`), and the blank lines (empty or
 * of white space only) between paragraphs are a run of their own. `ip`
 * takes one run, `ap` a paragraph with the blank lines after it (before
 * it, with none after) or blank lines with the paragraph after them. The
 * range is linewise. In visual mode a selection over several lines is
 * extended (backward when the head is above the anchor); so is a linewise
 * one already on the paragraph's first line.
 */

import { isVisual } from "../types";
import { defineTextObject } from "../registry";
import { isBlankLine } from "../text";
import { TextWalk } from "../textWalk";

export const paragraph = defineTextObject({
  id: "paragraph",
  keepsDirection: true,
  keys: ["p"],
  run(ctx, cursor, count, kind) {
    const include = kind === "around";
    const lines = ctx.buffer.getLineCount();
    const white = (n: number): boolean =>
      isBlankLine(ctx.buffer.getLineContent(n));
    const walk = new TextWalk(ctx.buffer);
    const startsParagraph = (n: number): boolean => walk.startsParagraph(n);

    let start = cursor.head.lineNumber;
    const visual = isVisual(ctx.mode);
    const anchorLine = cursor.anchor.lineNumber;

    /**
     * Extend the selection from line `start` by `count` paragraphs (and
     * blank runs, for `ap`): backward when the head is above the anchor.
     */
    const extend = () => {
      const dir = start < anchorLine ? -1 : 1;
      const edge = dir === -1 ? 1 : lines;
      for (let i = count; i > 0; i--) {
        if (start === edge) return undefined;
        let previousWhite: boolean | undefined;
        for (let t = 0; t < 2; t++) {
          start += dir;
          const startWhite = white(start);
          if (previousWhite === startWhite) {
            start -= dir;
            break;
          }
          for (;;) {
            if (start === edge) break;
            if (
              startWhite !== white(start + dir) ||
              (!startWhite && startsParagraph(start + (dir > 0 ? 1 : 0)))
            )
              break;
            start += dir;
          }
          if (!include) break;
          if (start === edge) break;
          previousWhite = startWhite;
        }
      }
      return dir === -1
        ? { type: "line" as const, startLine: start, endLine: anchorLine }
        : { type: "line" as const, startLine: anchorLine, endLine: start };
    };

    if (visual && start !== anchorLine) return extend();

    // Back to the start of the paragraph or of the blank lines.
    const whiteInFront = white(start);
    while (start > 1) {
      if (whiteInFront) {
        if (!white(start - 1)) break;
      } else if (white(start - 1) || startsParagraph(start)) break;
      start--;
    }

    // Past the end of any blank lines there.
    let end = start;
    while (end <= lines && white(end)) end++;
    end--;
    let i = count;
    if (!include && whiteInFront) i--;
    let doWhite = false;
    while (i-- > 0) {
      if (end === lines) return undefined;
      if (!include) doWhite = white(end + 1);
      if (include || !doWhite) {
        end++;
        while (end < lines && !white(end + 1) && !startsParagraph(end + 1))
          end++;
      }
      if (i === 0 && whiteInFront && include) break;
      if (include || doWhite) while (end < lines && white(end + 1)) end++;
    }

    // With no blank lines at the end, take those at the start.
    if (!whiteInFront && !white(end) && include)
      while (start > 1 && white(start - 1)) start--;

    // `Vipip` on a single line must not get stuck.
    if (visual && ctx.mode === "visualLine" && start === cursor.head.lineNumber)
      return extend();
    return { type: "line", startLine: start, endLine: end };
  },
});
