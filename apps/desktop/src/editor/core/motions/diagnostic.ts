/**
 * `]d` `[d` `]D` `[D`: the next, previous, last and first diagnostic, per
 * cursor (`docs/editor-extensions.md` "Features, keys and how each is
 * drawn"). A diagnostic is where it starts (several starting together are
 * one stop). `]d` and `[d` take a count and wrap at the ends of the buffer,
 * as Neovim's `vim.diagnostic.jump` does; `]D` and `[D` go to the last and
 * first and ignore it. Each cursor goes to its own, from where it is.
 *
 * With no server for the buffer they say so; with one that has published
 * nothing: `No more valid diagnostics to move to`.
 */

import type { MotionContext, MotionResult } from "../context";
import { noLanguageServer } from "../languageFeatures";
import { defineMotion } from "../registry";
import { comparePos } from "../types";
import type { Pos } from "../types";

/** The distinct places the buffer's diagnostics start at, in order. */
function stops(ctx: MotionContext): Pos[] | undefined {
  if (!ctx.features.provides("diagnostics")) {
    ctx.error(noLanguageServer(ctx.language.id, "diagnostics"));
    return undefined;
  }
  const out: Pos[] = [];
  for (const d of ctx.features.diagnostics()) {
    const at = {
      lineNumber: d.range.startLineNumber,
      column: d.range.startColumn,
    };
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

/** `count` stops on from `from`, wrapping, in `direction`. */
function step(
  list: readonly Pos[],
  from: Pos,
  direction: 1 | -1,
  count: number,
): Pos {
  let at = from;
  for (let i = 0; i < count; i++) {
    const ahead =
      direction === 1
        ? list.find((p) => comparePos(p, at) > 0)
        : [...list].reverse().find((p) => comparePos(p, at) < 0);
    at = ahead ?? (direction === 1 ? list[0] : list[list.length - 1]);
  }
  return at;
}

function relative(id: string, keys: readonly string[], direction: 1 | -1) {
  return defineMotion({
    id,
    keys,
    type: "exclusive",
    jump: true,
    run(ctx, cursor, count) {
      const list = stops(ctx);
      if (list === undefined) return undefined;
      return jumpTo(step(list, cursor.head, direction, count));
    },
  });
}

function end(id: string, key: string, last: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "exclusive",
    jump: true,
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
