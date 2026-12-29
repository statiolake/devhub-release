/**
 * `do`: the change under each cursor is put back as git's index has it
 * (`gitLines.ts`), one undo step; `:[range]diffget` (`ex/commands/change.ts`)
 * the ones its lines touch. Stock Neovim's key and command for taking a
 * change of a diff from the other side. Nothing is written, in the file or
 * in git: `u` undoes it.
 */

import { uncoded } from "../../../model/vimErrors";
import type { LineSpan } from "../lineSpans";
import type { LineChange } from "../../../model/lineDiff";
import type { ChangeContext } from "../context";
import { changesIn, changesOr, putBack } from "../gitLines";
import { defineAction } from "../registry";

/** Put back the changes that touch `spans`; fails, saying so, when none does. */
export function putBackIn(
  ctx: ChangeContext,
  spans: readonly LineSpan[],
): void {
  const changes = changesOr(ctx);
  if (changes === undefined) return;
  const back = new Set<LineChange>();
  for (const span of spans)
    for (const change of changesIn(changes, span)) back.add(change);
  if (back.size === 0) {
    ctx.error(
      uncoded("この行に Git の変更はありません。]c で次の変更へ移動できます"),
    );
    return;
  }
  for (const change of back) putBack(ctx, change);
}

export const putBackChange = defineAction({
  id: "putBackChange",
  title: "カーソル位置の Git の変更を元に戻す",
  english: "Put Back the Git Change Under the Cursor",
  keys: ["do"],
  repeatable: true,
  run(ctx) {
    putBackIn(
      ctx,
      ctx.cursors.cursors.map(({ head: { lineNumber } }) => ({
        start: lineNumber,
        end: lineNumber,
      })),
    );
  },
});
