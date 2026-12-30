/**
 * `do` (`docs/editor.md` "Git: what changed"); `:[range]diffget` is
 * `ex/commands/change.ts`.
 */

import { uncoded } from "../../../model/vimErrors";
import { cursorLines, type LineSpan } from "../lineSpans";
import type { LineChange } from "../../../model/lineDiff";
import type { ChangeContext } from "../context";
import { changesIn, changesOr, putBack } from "../gitLines";
import { defineAction } from "../registry";

/** Fails, saying so, when no change touches `spans`. */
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
    putBackIn(ctx, cursorLines(ctx.cursors));
  },
});
