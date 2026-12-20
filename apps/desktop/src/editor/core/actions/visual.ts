/**
 * Visual mode's own commands (`docs/editor.md` "Modes", "Multiple cursors"):
 * `v` `V` (enter, switch, leave), `{count}v` `{count}V`, `o`, `gv`, the
 * linewise operator keys `X D C R Y` (visual `S` is vim-surround's,
 * `operators/surround.ts`). (`:` with `'<,'>` is not here: it
 * needs F11's ex parser, and `lastVisual` is what `'<` `'>` will read.)
 * The operators themselves act on the selections in the engine (`d` `y`
 * `c`, and what O2, O3, O4 add), as do the text objects and the motions.
 *
 * - `v` `V` start charwise or linewise visual mode in normal mode (every
 *   cursor starts a selection, so N cursors are N selections); the same key
 *   leaves it, the other one switches.
 * - `{count}v` `{count}V` select the same amount of text as the last
 *   selection an operator acted on (its mode, lines and columns, times the
 *   count; `lastOperated`, as Vim's `resel_VIsual_mode`) from each cursor,
 *   or, with none, count characters (`v`) or lines (`V`). A selection left
 *   with `<Esc>` does not count (the mode hook says which operator, if
 *   any, ended visual mode).
 * - `o` swaps the two ends of every selection.
 * - `gv` reselects the last selection, all its cursors; in visual mode it
 *   swaps the current selection with it. The last selection is
 *   `lastVisual`, recorded when a visual mode ends (for any reason). Its
 *   positions are not followed through edits (K1's marks do that), only
 *   clamped when used. After `X D C R Y`, which go linewise for their
 *   operator, it keeps the mode they began in (`vX` then `gv` is charwise,
 *   Vim's `VIsual_mode_orig`).
 * - `X D C R Y` act on whole lines in charwise visual mode (as `Vd`,
 *   `Vc`, `Vy`), and `R` in block mode too; in block mode `X Y` are `d y`
 *   of the block and `D C` go to the end of every line (`$`).
 */

import type { ChangeContext, Pos, Place } from "../context";
import { clampPos } from "../cursors";
import { defineAction, defineHook, defineState } from "../registry";
import { graphemes } from "../text";
import { comparePos } from "../types";

type VisualMode = "visual" | "visualLine" | "visualBlock";

interface Selection {
  readonly anchor: Pos;
  readonly head: Pos;
  /** The selection went to the line ends (`$` in a block). */
  readonly eol: boolean;
}

/** The last visual selection, as `gv` and the marks `'<` `'>` read it. */
export interface SavedVisual {
  readonly mode: VisualMode;
  readonly selections: readonly Selection[];
  readonly primary: number;
}

export const lastVisual = defineState<SavedVisual | undefined>({
  id: "lastVisual",
  scope: "buffer",
  init: () => undefined,
});

/** The last selection an operator acted on, as `{count}v` reads it. */
export const lastOperated = defineState<SavedVisual | undefined>({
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

const isVisualMode = (mode: string): mode is VisualMode =>
  mode === "visual" || mode === "visualLine" || mode === "visualBlock";

function savedOf(
  mode: VisualMode,
  cursors: {
    readonly cursors: readonly {
      readonly anchor: Pos;
      readonly head: Pos;
      readonly wantX: number | "eol";
    }[];
    readonly primary: number;
  },
): SavedVisual {
  return {
    mode,
    primary: cursors.primary,
    selections: cursors.cursors.map((c) => ({
      anchor: c.anchor,
      head: c.head,
      eol: c.wantX === "eol",
    })),
  };
}

/** A visual mode ending, for any reason, is the last selection; by an operator, the last operated one too. */
export const recordVisual = defineHook({
  id: "recordVisual",
  on: "mode",
  run(ctx, event) {
    if (!isVisualMode(event.from) || isVisualMode(event.to)) return;
    const saved = savedOf(event.from, ctx.cursors);
    const original = ctx.get(originalMode);
    ctx.set(
      lastVisual,
      original !== undefined ? { ...saved, mode: original } : saved,
    );
    if (event.operator !== undefined) ctx.set(lastOperated, saved);
  },
});

// ---- positions -------------------------------------------------------------------

/** The index of the grapheme at `column` of `text` (its length at the line end). */
function indexAt(text: string, column: number): number {
  const units = graphemes(text);
  const found = units.findIndex((g) => g.index >= column - 1);
  return found < 0 ? units.length : found;
}

/** The column of grapheme `index` of `text`, the last one at most (1 on an empty line). */
function columnOf(text: string, index: number): number {
  const units = graphemes(text);
  if (units.length === 0) return 1;
  return units[Math.max(0, Math.min(index, units.length - 1))].index + 1;
}

function clampLine(ctx: ChangeContext, line: number): number {
  return Math.min(Math.max(line, 1), ctx.buffer.getLineCount());
}

function ordered(a: Pos, b: Pos): [Pos, Pos] {
  return comparePos(a, b) <= 0 ? [a, b] : [b, a];
}

// ---- v V -------------------------------------------------------------------------

/** What `{count}v` selects from `from`, by the amount of the last selection. */
function counted(
  ctx: ChangeContext,
  from: Pos,
  count: number,
  key: VisualMode,
  last: SavedVisual | undefined,
): { mode: VisualMode; head: Pos } {
  const lineText = (line: number) => ctx.buffer.getLineContent(line);
  const along = (width: number): Pos => ({
    lineNumber: from.lineNumber,
    column: columnOf(
      lineText(from.lineNumber),
      indexAt(lineText(from.lineNumber), from.column) + width - 1,
    ),
  });
  if (last === undefined) {
    // with none: count characters, or count lines
    return key === "visualLine"
      ? {
          mode: key,
          head: {
            lineNumber: clampLine(ctx, from.lineNumber + count - 1),
            column: from.column,
          },
        }
      : { mode: key, head: along(count) };
  }
  const sel = last.selections[last.primary];
  const [start, end] = ordered(sel.anchor, sel.head);
  const lines = end.lineNumber - start.lineNumber + 1;
  const lineAfter = clampLine(ctx, from.lineNumber + lines * count - 1);
  const first = indexAt(lineText(start.lineNumber), start.column);
  const final = indexAt(lineText(end.lineNumber), end.column);
  switch (last.mode) {
    case "visualLine":
      return {
        mode: last.mode,
        head: { lineNumber: lineAfter, column: from.column },
      };
    case "visualBlock": {
      const width =
        Math.abs(
          indexAt(lineText(sel.head.lineNumber), sel.head.column) -
            indexAt(lineText(sel.anchor.lineNumber), sel.anchor.column),
        ) + 1;
      return {
        mode: last.mode,
        head: {
          lineNumber: lineAfter,
          column: columnOf(
            lineText(lineAfter),
            indexAt(lineText(from.lineNumber), from.column) + width * count - 1,
          ),
        },
      };
    }
    case "visual":
      return lines === 1
        ? { mode: last.mode, head: along((final - first + 1) * count) }
        : {
            mode: last.mode,
            head: {
              lineNumber: lineAfter,
              column: columnOf(lineText(lineAfter), final),
            },
          };
  }
}

function enter(ctx: ChangeContext, key: "visual" | "visualLine"): void {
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
  const places: Place[] = [];
  let mode: VisualMode = key;
  for (const cursor of ctx.cursors.cursors) {
    const made = counted(ctx, cursor.head, ctx.count, key, last);
    mode = made.mode;
    places.push({ anchor: cursor.head, head: made.head });
  }
  ctx.placeCursors(places, ctx.cursors.primary);
  ctx.enterMode(mode);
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
    ctx.placeCursors(
      ctx.cursors.cursors.map((c) => ({ head: c.anchor, anchor: c.head })),
      ctx.cursors.primary,
    );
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
    if (isVisualMode(ctx.mode)) {
      ctx.set(lastVisual, savedOf(ctx.mode, ctx.cursors));
    }
    const fit = (p: Pos) => clampPos(ctx.buffer, p, last.mode);
    ctx.placeCursors(
      last.selections.map((s) => ({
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
      if (isVisualMode(ctx.mode)) ctx.set(originalMode, ctx.mode);
      try {
        if (!ctx.feedKeys(keys)) ctx.fail();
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
