/**
 * `:`: the ex command line (`docs/editor.md` "The command line"). The page
 * types the line (`page/CommandLine.tsx`, the `cmdline.ts` reducer); the
 * engine hands it to the ex commands (`ex/dispatch.ts`, the entries of
 * `ex/commands/`).
 *
 * In visual mode the line starts with `'<,'>` (`Engine.lineStart`), and
 * visual mode ends before it runs, so `'<` `'>` are the selections just
 * left: one span per selection. The cursor is at the selection's start then,
 * and when the line is left too (`Engine.leaveLine`), as in Vim. The line goes into the read-only `":`
 * register, whether it ran or failed (Vim's `last_cmdline`); `@:` runs it
 * again, as it ran: a line DevHub ran is DevHub's again (`runEx`,
 * `DevHubLines`). The history holds the lines typed, as Vim's (`:help
 * cmdline-history`: "Only commands that are typed are remembered"): the
 * command line keeps it (`page/CommandLine.tsx`). A line naming an action
 * (`action:<id>`) runs it in the mode the line was opened in, so from
 * visual mode the selection stays for it (`ex/parse.ts` `actionLine`).
 */

import { isVisual } from "../types";
import { selectionStart } from "../targets";
import { tabstop } from "../options/indent";
import { actionLine } from "../ex/parse";
import { defineAction } from "../registry";

export const exCommandLine = defineAction({
  id: "exCommandLine",
  title: "コマンドラインを開く",
  english: "Open Command Line",
  keys: [":"],
  modes: ["normal", "visual"],
  line: ":",
  run(ctx) {
    const line = ctx.line ?? "";
    // A line naming an action runs it as its key would here: from visual
    // mode, in visual mode, on the selection.
    const { mode } = ctx;
    if (isVisual(mode) && actionLine(line) === undefined) {
      ctx.cursors.cursors.forEach((cursor, index) => {
        ctx.placeCursor(
          index,
          selectionStart(ctx.buffer, cursor, mode, ctx.option(tabstop)),
        );
      });
      ctx.enterMode("normal");
    }
    ctx.runEx(line);
    if (line.trim() !== "") ctx.registers.setReadOnly(":", line);
  },
});
