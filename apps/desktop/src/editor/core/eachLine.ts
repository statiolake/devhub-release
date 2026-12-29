/** Fed keys on each of some lines: `:normal` with a range, `@` in visual mode. */

import { lineWithin } from "./buffer";
import type { ChangeContext } from "./context";

/**
 * `run` with one cursor at the start of each line. The lines are numbered
 * once, not followed through what the keys do to the text; one past its end
 * by then is its last line (`:%normal dd` empties the text), as in Neovim.
 * Where the keys
 * fail they stop, and the next line has its turn (`:%normal f,D`: a line
 * with no comma stays as it is); it fails when they did on every line.
 */
export function onEachLine(
  ctx: ChangeContext,
  lines: readonly number[],
  run: () => boolean,
): void {
  let ran = false;
  for (const line of lines) {
    const lineNumber = lineWithin(ctx.buffer, line);
    ctx.placeCursors([{ lineNumber, column: 1 }], 0);
    if (run()) ran = true;
  }
  if (!ran) ctx.fail();
}
