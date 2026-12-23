/**
 * `]d` `[d` `]D` `[D`: the next, previous, last and first diagnostic, per
 * cursor (`docs/language-servers.md` "Features, keys and how each is
 * drawn"). A diagnostic is where it starts (several starting together are
 * one stop). `]d` and `[d` take a count and wrap at the ends of the buffer,
 * as Neovim's `vim.diagnostic.jump` does; `]D` and `[D` go to the last and
 * first and ignore it. Each cursor goes to its own, from where it is. What
 * the primary's says is shown there, in the float `gd` opens (Neovim's
 * `jump.float`): who jumps to an error wants to read it.
 *
 * With no server for the buffer they say so; with one that has published
 * nothing: `No more valid diagnostics to move to`.
 */

import { diagnosticsMarkdown } from "../actions/diagnostic";
import type { MotionContext, MotionResult } from "../context";
import { clampPos } from "../cursors";
import type { Diagnostic } from "../../../model/languageRequests";
import { noLanguageServer } from "../languageFeatures";
import { defineMotion } from "../registry";
import { comparePos } from "../types";
import { stopFrom } from "../stops";
import type { Pos } from "../types";

/**
 * Where the cursor stands on `d`: its start. One past the line's last
 * character (a missing `;`) is on that character, where a cursor can be: a
 * jump from there goes on to the next, not to the same again.
 */
function placeOf(ctx: MotionContext, d: Diagnostic): Pos {
  const start = {
    lineNumber: d.range.startLineNumber,
    column: d.range.startColumn,
  };
  return ctx.operator === undefined
    ? clampPos(ctx.buffer, start, ctx.mode)
    : start;
}

/** The distinct places the buffer's diagnostics start at, in order. */
function stops(ctx: MotionContext): Pos[] | undefined {
  if (!ctx.features.provides("diagnostics")) {
    ctx.error(noLanguageServer(ctx, "diagnostics"));
    return undefined;
  }
  const out: Pos[] = [];
  for (const d of ctx.features.diagnostics()) {
    const at = placeOf(ctx, d);
    const last = out.at(-1);
    if (last === undefined || comparePos(last, at) !== 0) out.push(at);
  }
  if (out.length === 0) {
    ctx.error("移動できる診断はこれ以上ありません");
    return undefined;
  }
  return out;
}

function jumpTo(pos: Pos): MotionResult {
  return { pos, type: "exclusive" };
}

/** The jump landed: the diagnostics that start where the primary now stands. */
function showLanded(ctx: MotionContext, at: Pos): void {
  const here = ctx.features
    .diagnostics()
    .filter((d) => comparePos(placeOf(ctx, d), at) === 0);
  ctx.floats.open({
    at,
    markdown: diagnosticsMarkdown(here),
    about: "diagnostic",
    prefer: "below",
  });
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
      return jumpTo(stopFrom(list, cursor.head, direction, count, comparePos));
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
      return jumpTo(last ? list[list.length - 1] : list[0]);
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
