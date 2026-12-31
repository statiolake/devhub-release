/**
 * `]d` `[d` `]D` `[D`, per cursor (`docs/language-servers.md` "Features, keys
 * and how each is drawn"). `]d` and `[d` wrap at the ends of the buffer, as
 * Neovim's `vim.diagnostic.jump` does. What the primary's says is shown there,
 * in the float `gd` opens (Neovim's `jump.float`): who jumps to an error wants
 * to read it.
 */

import { uncoded } from "../../../model/vimErrors";
import { openDiagnostics } from "../actions/diagnostic";
import type { MotionContext } from "../context";
import { clampPos } from "../cursors";
import type { Diagnostic } from "../../../model/languageRequests";
import { serves } from "../languageFeatures";
import { defineMotion, landsOn } from "../registry";
import { comparePos, posEquals, rangeStart } from "../types";
import { stopFrom } from "../stops";
import type { Pos } from "../types";

/**
 * Where the cursor stands on `d`: its start. One past the line's last
 * character (a missing `;`) is on that character, where a cursor can be: a
 * jump from there goes on to the next, not to the same again.
 */
function placeOf(ctx: MotionContext, d: Diagnostic): Pos {
  const start = rangeStart(d.range);
  return ctx.operator === undefined
    ? clampPos(ctx.buffer, start, ctx.mode)
    : start;
}

/** In order; several diagnostics starting together are one stop. */
function stops(ctx: MotionContext): Pos[] | undefined {
  if (!serves(ctx, "diagnostics")) return undefined;
  const out: Pos[] = [];
  for (const d of ctx.features.diagnostics()) {
    const at = placeOf(ctx, d);
    const last = out.at(-1);
    if (last === undefined || !posEquals(last, at)) out.push(at);
  }
  if (out.length === 0) {
    ctx.error(uncoded("移動できる診断はこれ以上ありません"));
    return undefined;
  }
  return out;
}

/** Those that start where the primary now stands. */
function showLanded(ctx: MotionContext, at: Pos): void {
  const here = ctx.features
    .diagnostics()
    .filter((d) => posEquals(placeOf(ctx, d), at));
  openDiagnostics(ctx, at, here);
}

function relative(id: string, keys: readonly string[], direction: 1 | -1) {
  return defineMotion({
    id,
    keys,
    type: "exclusive",
    jump: true,
    landed: showLanded,
    run(ctx, cursor, count) {
      const list = stops(ctx);
      if (list === undefined) return undefined;
      return landsOn(stopFrom(list, cursor.head, direction, count, comparePos));
    },
  });
}

function end(id: string, key: string, last: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "exclusive",
    jump: true,
    landed: showLanded,
    run(ctx) {
      const list = stops(ctx);
      if (list === undefined) return undefined;
      return landsOn(last ? list[list.length - 1] : list[0]);
    },
  });
}

export const nextDiagnostic = relative(
  "nextDiagnostic",
  ["]d", "<M-n>", "<C-n>"],
  1,
);
export const previousDiagnostic = relative(
  "previousDiagnostic",
  ["[d", "<M-p>", "<C-p>"],
  -1,
);
export const lastDiagnostic = end("lastDiagnostic", "]D", true);
export const firstDiagnostic = end("firstDiagnostic", "[D", false);
