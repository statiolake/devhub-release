/**
 * Visual mode's own commands (`docs/editor.md` "Modes", "Multiple cursors");
 * visual `S` is vim-surround's (`operators/surround.ts`).
 *
 * `{count}v` `{count}V` select, from each cursor, the amount of the last
 * selection an operator acted on (`amount.ts`, times the count;
 * `lastOperated`). A selection left with `<Esc>` does not count.
 *
 * The last selection, `gv`'s, is `lastVisual`, recorded when a visual mode
 * ends, for any reason. Its positions are not followed through edits, as the
 * marks' are, but clamped when used; only lines moved whole take it with them
 * (`carryMarks`). After `X D C R Y`, which go linewise for their operator, it
 * keeps the mode they began in (`vX` then `gv` is charwise, Vim's
 * `VIsual_mode_orig`).
 */

import { nextGrapheme } from "../text";

import { lineWithin } from "../buffer";
import {
  isVisual,
  type VisualMode,
  type Amount,
  type CursorSet,
  type CursorPlace,
  type CursorPlaces,
  turned,
} from "../types";
import type { ChangeContext, Pos } from "../context";
import { clampPos } from "../cursors";
import { defineAction, defineHook, defineState } from "../registry";
import { headOfAmount } from "../amount";
import { tabstop } from "../options/indent";

interface VisualSelection extends CursorPlace {
  /** The selection went to the line ends (`$` in a block). */
  readonly eol: boolean;
}

/** As `gv` and the marks `'<` `'>` read it. */
export interface SavedVisual extends CursorPlaces {
  readonly mode: VisualMode;
  readonly cursors: readonly VisualSelection[];
}

export const lastVisual = defineState<SavedVisual | undefined>({
  id: "lastVisual",
  scope: "buffer",
  init: () => undefined,
});

/** As `{count}v` reads it. */
export const lastOperated = defineState<Amount | undefined>({
  id: "lastOperated",
  scope: "buffer",
  init: () => undefined,
});

/** The mode `X D C R Y` began in while their operator runs, for `gv`. */
const originalMode = defineState<VisualMode | undefined>({
  id: "visual.originalMode",
  scope: "engine",
  init: () => undefined,
});

function savedOf(mode: VisualMode, cursors: CursorSet): SavedVisual {
  return {
    mode,
    primary: cursors.primary,
    cursors: cursors.cursors.map((c) => ({
      anchor: c.anchor,
      head: c.head,
      eol: c.wantX === "eol",
    })),
  };
}

export const recordVisual = defineHook({
  id: "recordVisual",
  on: "mode",
  run(ctx, event) {
    if (!isVisual(event.from) || isVisual(event.to)) return;
    const saved = savedOf(event.from, ctx.cursors);
    const original = ctx.get(originalMode);
    ctx.set(
      lastVisual,
      original !== undefined ? { ...saved, mode: original } : saved,
    );
    if (event.operated !== undefined) ctx.set(lastOperated, event.operated);
  },
});

// ---- v V -------------------------------------------------------------------------

function counted(
  ctx: ChangeContext,
  from: Pos,
  count: number,
  key: VisualMode,
  last: Amount | undefined,
): Pos {
  if (last !== undefined)
    return headOfAmount(ctx.buffer, from, last, ctx.option(tabstop), count);
  // with none: count characters, or count lines
  if (key === "visualLine")
    return {
      lineNumber: lineWithin(ctx.buffer, from.lineNumber + count - 1),
      column: from.column,
    };
  const text = ctx.buffer.getLineContent(from.lineNumber);
  let index = from.column - 1;
  for (let left = count - 1; left > 0 && index < text.length; left--)
    index = nextGrapheme(text, index);
  return { lineNumber: from.lineNumber, column: index + 1 };
}

function enter(
  ctx: ChangeContext,
  key: Exclude<VisualMode, "visualBlock">,
): void {
  if (ctx.mode === key) {
    ctx.enterMode("normal");
    return;
  }
  if (ctx.mode !== "normal") {
    // switching between visual modes keeps the selections
    ctx.enterMode(key);
    return;
  }
  if (ctx.count === undefined) {
    ctx.enterMode(key);
    return;
  }
  const last = ctx.get(lastOperated);
  const { count } = ctx;
  ctx.placeCursors(
    ctx.cursors.cursors.map(({ head }) => ({
      anchor: head,
      head: counted(ctx, head, count, key, last),
      ...(last?.toEol === true ? { wantX: "eol" as const } : {}),
    })),
    ctx.cursors.primary,
  );
  ctx.enterMode(last?.mode ?? key);
}

export const visualChar = defineAction({
  id: "visualChar",
  title: "文字単位のビジュアルモード",
  english: "Visual Mode",
  keys: ["v"],
  modes: ["normal", "visual"],
  run(ctx) {
    enter(ctx, "visual");
  },
});

export const visualLine = defineAction({
  id: "visualLine",
  title: "行単位のビジュアルモード",
  english: "Visual Line Mode",
  keys: ["V"],
  modes: ["normal", "visual"],
  run(ctx) {
    enter(ctx, "visualLine");
  },
});

// ---- o gv --------------------------------------------------------------------------

export const visualOtherEnd = defineAction({
  id: "visualOtherEnd",
  title: "選択範囲のもう一方の端へ",
  english: "Go to Other End of Selection",
  keys: ["o"],
  modes: ["visual"],
  run(ctx) {
    ctx.placeCursors(ctx.cursors.cursors.map(turned), ctx.cursors.primary);
  },
});

export const reselectVisual = defineAction({
  id: "reselectVisual",
  title: "前回の選択範囲を選び直す",
  english: "Reselect Last Selection",
  keys: ["gv"],
  modes: ["normal", "visual"],
  run(ctx) {
    const last = ctx.get(lastVisual);
    if (last === undefined) {
      ctx.fail();
      return;
    }
    if (isVisual(ctx.mode)) {
      ctx.set(lastVisual, savedOf(ctx.mode, ctx.cursors));
    }
    const fit = (p: Pos) => clampPos(ctx.buffer, p, last.mode);
    ctx.placeCursors(
      last.cursors.map((s) => ({
        anchor: fit(s.anchor),
        head: fit(s.head),
        ...(s.eol ? { wantX: "eol" as const } : {}),
      })),
      last.primary,
    );
    ctx.enterMode(last.mode);
  },
});

// ---- X D C R Y -------------------------------------------------------------------------

/**
 * A visual command that is another one on whole lines: it goes linewise
 * (`V`, unless it is already) and types the operator. `block` says what a
 * block does instead: `"same"` (the operator on the block), `"eol"` (to the
 * end of every line), or `"lines"` (the same as the other modes).
 */
function linewise(
  id: string,
  key: string,
  operator: string,
  block: "same" | "eol" | "lines",
  title: string,
  english: string,
) {
  return defineAction({
    id,
    title,
    english,
    keys: [key],
    modes: ["visual"],
    run(ctx) {
      const keys: string[] = [];
      if (ctx.mode === "visualBlock" && block !== "lines") {
        if (block === "eol") {
          ctx.placeCursors(
            ctx.cursors.cursors.map((c) => ({
              head: c.head,
              anchor: c.anchor,
              wantX: "eol" as const,
            })),
            ctx.cursors.primary,
          );
        }
      } else if (ctx.mode !== "visualLine") {
        keys.push("V");
      }
      if (ctx.register !== undefined) keys.push('"', ctx.register);
      keys.push(operator);
      if (isVisual(ctx.mode)) ctx.set(originalMode, ctx.mode);
      try {
        if (!ctx.feedKeys(keys, { noremap: true })) ctx.fail();
      } finally {
        ctx.set(originalMode, undefined);
      }
    },
  });
}

export const visualDeleteLines = linewise(
  "visualDeleteLines",
  "X",
  "d",
  "same",
  "選択した行を削除",
  "Delete Selected Lines",
);
export const visualDeleteToEnd = linewise(
  "visualDeleteToEnd",
  "D",
  "d",
  "eol",
  "選択した行を削除（矩形では行末まで）",
  "Delete Selected Lines (Block: to Line End)",
);
export const visualChangeToEnd = linewise(
  "visualChangeToEnd",
  "C",
  "c",
  "eol",
  "選択した行を消して挿入（矩形では行末まで）",
  "Change Selected Lines (Block: to Line End)",
);
export const visualReplaceLines = linewise(
  "visualReplaceLines",
  "R",
  "c",
  "lines",
  "選択した行を消して挿入",
  "Change Selected Lines",
);
export const visualYankLines = linewise(
  "visualYankLines",
  "Y",
  "y",
  "same",
  "選択した行をヤンク",
  "Yank Selected Lines",
);
