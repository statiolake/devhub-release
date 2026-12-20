/**
 * `K`: the hover at the primary cursor in the page's float
 * (`docs/editor-extensions.md` "Features, keys and how each is drawn"). `K`
 * again, while a float is open, gives it the keys. Without a server for the
 * buffer it says so; a server's error is the command's error; a server with
 * nothing to say is `No information available`.
 */

import { noLanguageServer } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";

export const hover = defineAction({
  id: "hover",
  title: "カーソル位置の情報を表示",
  english: "Show Hover",
  keys: ["K", "gh"],
  run(ctx) {
    if (ctx.floats.focus()) return;
    if (!ctx.features.provides("hover")) {
      ctx.error(noLanguageServer(ctx.language.id, "hover"));
      return;
    }
    const at = ctx.cursors.cursors[ctx.cursors.primary].head;
    ctx.awaitResult(
      ctx.features.request("hover", { pos: at }),
      (after, answer) => {
        if (answer === null || answer.markdown.trim() === "") {
          after.message("情報はありません");
          return;
        }
        after.floats.open({ at, markdown: answer.markdown });
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
