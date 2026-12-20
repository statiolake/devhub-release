/**
 * Folding (`:help fold-commands`): `zo zO zc zC za zA zv zR zM` and the
 * motions `zj zk [z ]z`, on the view's folds (`View.folding`: Monaco's
 * indentation folding, `docs/editor.md` "Folding"). There is no `zf`, `zd`
 * or 'foldmethod': the folds are the text's indentation, and what is closed
 * is the view's.
 *
 * "The fold under the cursor" is the chain of regions that contain the
 * cursor's line, outermost first. With N cursors every cursor has its own
 * chain; the regions of all of them are opened or closed together, and the
 * command fails (E490) only where no cursor is in a fold.
 *
 * - `zo` opens the first `count` closed folds of the chain (outermost
 *   first, so a closed fold inside a closed fold opens from the outside);
 *   `zO` opens the whole chain and every fold inside the innermost one;
 *   `zv` opens the whole chain, just enough to show the line.
 * - `zc` closes the `count` innermost open folds of the chain above the
 *   first closed one (a closed fold hides what is in it); `zC` closes the
 *   whole chain.
 * - `za` opens when the line is in a closed fold and closes when it is not
 *   (`zo` or `zc` with the count); `zA` does the same recursively
 *   (`zO` or `zC`).
 * - `zR` opens every fold, `zM` closes every fold.
 *
 * A cursor on a line a closed fold now hides moves to the fold's first
 * line, as in Vim, so the carets are always on a row of the window.
 *
 * `zj` moves to the start of the next fold, `zk` to the end of the previous
 * one, `[z` to the start and `]z` to the end of the open fold the cursor is
 * in (from a fold's own first line, `[z` goes to the start of the fold
 * around it). They are linewise, go to column 1, are jumps, and count times
 * as far as there are folds. A closed fold counts as one fold: the folds
 * inside it are not visited, and `zk` onto it lands on its first line.
 * Each fails where it finds no fold at all.
 */

import type { ChangeContext, MotionContext } from "../context";
import { isVisual } from "../cursors";
import { defineAction, defineMotion } from "../registry";
import { lastGraphemeStart } from "../text";
import type { Cursor, Pos } from "../types";
import type { FoldRegion } from "../view";

/** The regions containing `line`, outermost first. */
function chainAt(regions: readonly FoldRegion[], line: number): FoldRegion[] {
  return regions.filter((r) => r.startLine <= line && line <= r.endLine);
}

/** Every region inside `of` (itself included). */
function within(regions: readonly FoldRegion[], of: FoldRegion): FoldRegion[] {
  return regions.filter(
    (r) => r.startLine >= of.startLine && r.endLine <= of.endLine,
  );
}

/** The regions a closed region hides lines of: those that start inside another, collapsed one. */
function hiddenStarts(regions: readonly FoldRegion[]): Set<number> {
  const hidden = new Set<number>();
  for (const q of regions) {
    if (!q.collapsed) continue;
    for (const r of regions) {
      if (r.startLine > q.startLine && r.startLine <= q.endLine) {
        hidden.add(r.startLine);
      }
    }
  }
  return hidden;
}

/** What a z-command does at each cursor's chain: the regions to set, or none. */
type Pick = (
  chain: FoldRegion[],
  regions: readonly FoldRegion[],
) => FoldRegion[];

function setFolds(ctx: ChangeContext, collapsed: boolean, pick: Pick): void {
  const regions = ctx.view.folding.regions();
  const starts = new Set<number>();
  let found = false;
  for (const cursor of ctx.cursors.cursors) {
    const chain = chainAt(regions, cursor.head.lineNumber);
    if (chain.length === 0) continue;
    found = true;
    for (const r of pick(chain, regions)) starts.add(r.startLine);
  }
  if (!found) {
    ctx.error("E490: 折りたたみがありません");
    return;
  }
  if (starts.size > 0) {
    ctx.view.folding.setCollapsed([...starts], collapsed);
  }
  if (collapsed) keepCursorsShown(ctx);
}

/** A cursor on a line that is now hidden goes to the first line of the fold that hides it. */
function keepCursorsShown(ctx: ChangeContext): void {
  const regions = ctx.view.folding.regions();
  const visual = isVisual(ctx.mode);
  ctx.cursors.cursors.forEach((cursor, index) => {
    const line = cursor.head.lineNumber;
    const hiding = regions.find(
      (r) => r.collapsed && r.startLine < line && line <= r.endLine,
    );
    if (!hiding) return;
    const text = ctx.buffer.getLineContent(hiding.startLine);
    const head: Pos = {
      lineNumber: hiding.startLine,
      column: Math.min(cursor.head.column, lastGraphemeStart(text) + 1),
    };
    ctx.placeCursor(index, {
      head,
      anchor: visual ? cursor.anchor : head,
      wantX: cursor.wantX,
    });
  });
}

const openFirst =
  (count: number): Pick =>
  (chain) =>
    chain.filter((r) => r.collapsed).slice(0, count);

const openAll: Pick = (chain, regions) => [
  ...chain,
  ...within(regions, chain[chain.length - 1]),
];

const closeInnermost =
  (count: number): Pick =>
  (chain) => {
    const open: FoldRegion[] = [];
    for (const r of chain) {
      if (r.collapsed) break;
      open.push(r);
    }
    return open.slice(-count);
  };

const closeChain: Pick = (chain) => chain;

/** Whether any cursor is on a line inside a closed fold. */
function inClosedFold(ctx: ChangeContext): boolean {
  const regions = ctx.view.folding.regions();
  return ctx.cursors.cursors.some((c) =>
    chainAt(regions, c.head.lineNumber).some((r) => r.collapsed),
  );
}

export const foldOpen = defineAction({
  id: "foldOpen",
  title: "折り畳みを開く",
  english: "Open Fold",
  keys: ["zo"],
  modes: ["normal", "visual"],
  run: (ctx, count) => {
    setFolds(ctx, false, openFirst(count));
  },
});

export const foldOpenAll = defineAction({
  id: "foldOpenAll",
  title: "カーソル位置の折り畳みをすべて開く",
  english: "Open Folds at Cursor Recursively",
  keys: ["zO"],
  modes: ["normal", "visual"],
  run: (ctx) => {
    setFolds(ctx, false, openAll);
  },
});

export const foldClose = defineAction({
  id: "foldClose",
  title: "折り畳みを閉じる",
  english: "Close Fold",
  keys: ["zc"],
  modes: ["normal", "visual"],
  run: (ctx, count) => {
    setFolds(ctx, true, closeInnermost(count));
  },
});

export const foldCloseAll = defineAction({
  id: "foldCloseAll",
  title: "カーソル位置の折り畳みをすべて閉じる",
  english: "Close Folds at Cursor Recursively",
  keys: ["zC"],
  modes: ["normal", "visual"],
  run: (ctx) => {
    setFolds(ctx, true, closeChain);
  },
});

export const foldToggle = defineAction({
  id: "foldToggle",
  title: "折り畳みを切り替える",
  english: "Toggle Fold",
  keys: ["za"],
  modes: ["normal", "visual"],
  run: (ctx, count) => {
    if (inClosedFold(ctx)) setFolds(ctx, false, openFirst(count));
    else setFolds(ctx, true, closeInnermost(count));
  },
});

export const foldToggleAll = defineAction({
  id: "foldToggleAll",
  title: "カーソル位置の折り畳みをすべて切り替える",
  english: "Toggle Folds at Cursor Recursively",
  keys: ["zA"],
  modes: ["normal", "visual"],
  run: (ctx) => {
    if (inClosedFold(ctx)) setFolds(ctx, false, openAll);
    else setFolds(ctx, true, closeChain);
  },
});

export const foldView = defineAction({
  id: "foldView",
  title: "カーソル行が見えるまで折り畳みを開く",
  english: "Open Folds to Reveal Cursor",
  keys: ["zv"],
  modes: ["normal", "visual"],
  run: (ctx) => {
    setFolds(ctx, false, (chain) => chain.filter((r) => r.collapsed));
  },
});

export const foldOpenEverything = defineAction({
  id: "foldOpenEverything",
  title: "ファイルの折り畳みをすべて開く",
  english: "Open All Folds",
  keys: ["zR"],
  modes: ["normal", "visual"],
  run(ctx) {
    const regions = ctx.view.folding.regions();
    const closed = regions.filter((r) => r.collapsed).map((r) => r.startLine);
    if (closed.length > 0) ctx.view.folding.setCollapsed(closed, false);
  },
});

export const foldCloseEverything = defineAction({
  id: "foldCloseEverything",
  title: "ファイルの折り畳みをすべて閉じる",
  english: "Close All Folds",
  keys: ["zM"],
  modes: ["normal", "visual"],
  run(ctx) {
    const regions = ctx.view.folding.regions();
    const open = regions.filter((r) => !r.collapsed).map((r) => r.startLine);
    if (open.length > 0) ctx.view.folding.setCollapsed(open, true);
    keepCursorsShown(ctx);
  },
});

// ---- motions ------------------------------------------------------------------

function lineStart(lineNumber: number): Pos {
  return { lineNumber, column: 1 };
}

/** Repeat `step` `count` times; the last line reached, or `undefined` when it never moved. */
function repeat(
  line: number,
  count: number,
  step: (from: number) => number | undefined,
): Pos | undefined {
  let at = line;
  let moved = false;
  for (let i = 0; i < count; i++) {
    const next = step(at);
    if (next === undefined) break;
    at = next;
    moved = true;
  }
  return moved ? lineStart(at) : undefined;
}

export const foldNext = defineMotion({
  id: "foldNext",
  keys: ["zj"],
  type: "linewise",
  jump: true,
  run(ctx: MotionContext, cursor: Cursor, count: number) {
    const regions = ctx.view.folding.regions();
    const hidden = hiddenStarts(regions);
    return repeat(
      cursor.head.lineNumber,
      count,
      (from) =>
        regions
          .filter((r) => r.startLine > from && !hidden.has(r.startLine))
          .map((r) => r.startLine)
          .sort((a, b) => a - b)[0],
    );
  },
});

export const foldPrevious = defineMotion({
  id: "foldPrevious",
  keys: ["zk"],
  type: "linewise",
  jump: true,
  run(ctx: MotionContext, cursor: Cursor, count: number) {
    const regions = ctx.view.folding.regions();
    const hidden = hiddenStarts(regions);
    return repeat(cursor.head.lineNumber, count, (from) => {
      const before = regions
        .filter((r) => r.endLine < from && !hidden.has(r.startLine))
        .sort((a, b) => b.endLine - a.endLine || b.startLine - a.startLine)[0];
      if (!before) return undefined;
      return before.collapsed ? before.startLine : before.endLine;
    });
  },
});

export const foldStart = defineMotion({
  id: "foldStart",
  keys: ["[z"],
  type: "linewise",
  jump: true,
  run(ctx: MotionContext, cursor: Cursor, count: number) {
    const regions = ctx.view.folding.regions();
    return repeat(
      cursor.head.lineNumber,
      count,
      (from) =>
        chainAt(regions, from)
          .filter((r) => !r.collapsed && r.startLine < from)
          .at(-1)?.startLine,
    );
  },
});

export const foldEnd = defineMotion({
  id: "foldEnd",
  keys: ["]z"],
  type: "linewise",
  jump: true,
  run(ctx: MotionContext, cursor: Cursor, count: number) {
    const regions = ctx.view.folding.regions();
    return repeat(
      cursor.head.lineNumber,
      count,
      (from) =>
        chainAt(regions, from)
          .filter((r) => !r.collapsed && r.endLine > from)
          .at(-1)?.endLine,
    );
  },
});
