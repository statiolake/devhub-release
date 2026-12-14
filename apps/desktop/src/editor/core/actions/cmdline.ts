/**
 * `:`: the ex command line (`docs/editor.md` "The command line"). The page
 * types the line (`page/CommandLine.tsx`, the `cmdline.ts` reducer); the
 * engine hands it to the ex commands (`ex/dispatch.ts`, the entries of
 * `ex/commands/`).
 *
 * In visual mode the line starts with `'<,'>` (`Engine.lineStart`), and
 * visual mode ends before it runs, so `'<` `'>` are the selections just
 * left: one span per selection. The line goes into the read-only `":`
 * register, whether it ran or failed (Vim's `last_cmdline`); `@:` runs it
 * again, as it ran: a line DevHub ran is DevHub's again (`runEx`,
 * `DevHubLines`). The history holds the lines typed, as Vim's (`:help
 * cmdline-history`: "Only commands that are typed are remembered"): the
 * command line keeps it (`page/CommandLine.tsx`).
 */

import { isVisual } from "../cursors";
import { defineAction } from "../registry";

export const exCommandLine = defineAction({
  id: "exCommandLine",
  keys: [":"],
  modes: ["normal", "visual"],
  line: ":",
  run(ctx) {
    const line = ctx.line ?? "";
    if (isVisual(ctx.mode)) ctx.enterMode("normal");
    ctx.runEx(line);
    if (line.trim() !== "") ctx.registers.setReadOnly(":", line);
  },
});
