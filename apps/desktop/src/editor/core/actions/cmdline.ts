/**
 * `:`: the ex command line (`docs/editor.md` "The command line"). The page
 * types the line (`page/CommandLine.tsx`, the `cmdline.ts` reducer); the
 * engine hands it to the ex commands (`ex/dispatch.ts`, the entries of
 * `ex/commands/`).
 *
 * In visual mode the line starts with `'<,'>` (`Engine.lineStart`), and
 * visual mode ends before it runs, so `'<` `'>` are the selections just
 * left: one span per selection. The line goes into the `:` history and
 * the read-only `":` register, whether it ran or failed (Vim's
 * `last_cmdline`); `@:` runs it again without either.
 */

import { exHistory } from "../cmdline";
import { isVisual } from "../cursors";
import { defineAction } from "../registry";
import { pushHistory } from "../search";

export const exCommandLine = defineAction({
  id: "exCommandLine",
  keys: [":"],
  modes: ["normal", "visual"],
  line: ":",
  run(ctx) {
    const line = ctx.line ?? "";
    if (isVisual(ctx.mode)) ctx.enterMode("normal");
    ctx.set(exHistory, pushHistory(ctx.get(exHistory), line));
    ctx.runEx(line);
    if (line.trim() !== "") ctx.registers.setReadOnly(":", line);
  },
});
