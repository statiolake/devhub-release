/**
 * Folding (`:help fold-commands`, `docs/editor.md` "Folding").
 *
 * "The fold under the cursor" is the chain of regions that contain the cursor's
 * line, outermost first; with N cursors every cursor has its own. `zo` opens
 * from the outside, as a closed fold hides what is in it; `zc` closes the
 * `count` innermost open folds above the first closed one.
 *
 * `zj zk [z ]z` count times as far as there are folds, and each fails where it
 * finds no fold at all. From a fold's own first line, `[z` goes to the start of
 * the fold around it.
 */

import { spanHas } from "../lineSpans";
import { clampPos, movedTo } from "../cursors";
import { vimError } from "../../../model/vimErrors";
import type { ChangeContext } from "../context";
import { defineAction, defineMotion } from "../registry";
import { type Pos } from "../types";
import type { FoldRegion } from "../view";
import { isSpanIn } from "../../../model/textParts";

/** Outermost first. */
function chainAt(regions: readonly FoldRegion[], line: number): FoldRegion[] {
  return regions.filter((r) => spanHas(r, line));
}

/** Itself included. */
function within(regions: readonly FoldRegion[], of: FoldRegion): FoldRegion[] {
  return regions.filter((r) => isSpanIn(r, of));
}

/** It hides every line of it but the first. */
const hides = (region: FoldRegion, line: number): boolean =>
  region.collapsed && line > region.start && spanHas(region, line);

/** Those that start inside another, collapsed one. */
function hiddenStarts(regions: readonly FoldRegion[]): Set<number> {
  const closed = regions.filter((r) => r.collapsed);
  return new Set(
    regions
      .map(({ start }) => start)
      .filter((line) => closed.some((region) => hides(region, line))),
  );
}

/** The regions of a cursor's chain a z-command sets. */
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
    for (const r of pick(chain, regions)) starts.add(r.start);
  }
  if (!found) {
    ctx.error(vimError.noFold);
    return;
  }
  if (starts.size > 0) {
    ctx.view.folding.setCollapsed([...starts], collapsed);
  }
  if (collapsed) keepCursorsShown(ctx);
}

function keepCursorsShown(ctx: ChangeContext): void {
  const regions = ctx.view.folding.regions();
  ctx.cursors.cursors.forEach((cursor, index) => {
    const line = cursor.head.lineNumber;
    const hiding = regions.find((r) => hides(r, line));
    if (!hiding) return;
    const head = clampPos(
      ctx.buffer,
      { lineNumber: hiding.start, column: cursor.head.column },
      "normal",
    );
    ctx.placeCursor(index, {
      ...movedTo(cursor, head, ctx.mode),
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
    const closed = regions.filter((r) => r.collapsed).map((r) => r.start);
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
    const open = regions.filter((r) => !r.collapsed).map((r) => r.start);
    if (open.length > 0) ctx.view.folding.setCollapsed(open, true);
    keepCursorsShown(ctx);
  },
});

// ---- motions ------------------------------------------------------------------

function lineStart(lineNumber: number): Pos {
  return { lineNumber, column: 1 };
}

function foldMotion(
  id: string,
  key: string,
  step: (regions: readonly FoldRegion[], from: number) => number | undefined,
) {
  return defineMotion({
    id,
    keys: [key],
    type: "linewise",
    jump: true,
    run(ctx, cursor, count) {
      const regions = ctx.view.folding.regions();
      let at: number | undefined;
      for (let i = 0; i < count; i++) {
        const next = step(regions, at ?? cursor.head.lineNumber);
        if (next === undefined) break;
        at = next;
      }
      return at === undefined ? undefined : { pos: lineStart(at) };
    },
  });
}

/** The regions a jump visits: a closed one is one fold, whatever is in it. */
function visited(regions: readonly FoldRegion[]): FoldRegion[] {
  const hidden = hiddenStarts(regions);
  return regions.filter((r) => !hidden.has(r.start));
}

/** The innermost open fold `line` is in, of those `also` takes. */
const openAt = (
  regions: readonly FoldRegion[],
  line: number,
  also: (region: FoldRegion) => boolean,
): FoldRegion | undefined =>
  chainAt(regions, line)
    .filter((r) => !r.collapsed && also(r))
    .at(-1);

export const foldNext = foldMotion(
  "foldNext",
  "zj",
  (regions, from) =>
    visited(regions)
      .map((r) => r.start)
      .filter((line) => line > from)
      .sort((a, b) => a - b)[0],
);

export const foldPrevious = foldMotion(
  "foldPrevious",
  "zk",
  (regions, from) => {
    const before = visited(regions)
      .filter((r) => r.end < from)
      .sort((a, b) => b.end - a.end || b.start - a.start)[0];
    return before?.collapsed === true ? before.start : before?.end;
  },
);

export const foldStart = foldMotion(
  "foldStart",
  "[z",
  (regions, from) => openAt(regions, from, (r) => r.start < from)?.start,
);

export const foldEnd = foldMotion(
  "foldEnd",
  "]z",
  (regions, from) => openAt(regions, from, (r) => r.end > from)?.end,
);
