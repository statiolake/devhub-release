/**
 * `K`: the hover at the primary cursor in the page's float
 * (`docs/language-servers.md` "Features, keys and how each is drawn"). `K`
 * again, while a float is open, gives it the keys. Without a server for the
 * buffer it says so; a server's error is the command's error; a server with
 * nothing to say is `No information available`. The diagnostics the cursor
 * stands on come first, over the hover, as in VS Code's: they are there at
 * once, whatever the server answers, or with none that gives hovers.
 */

import { hoverSections } from "../../../model/languageRequests";
import { noLanguageServer } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import { diagnosticsAt, diagnosticsMarkdown } from "./diagnostic";

export const hover = defineAction({
  id: "hover",
  title: "カーソル位置の情報を表示",
  english: "Show Hover",
  keys: ["K", "gh"],
  run(ctx) {
    if (ctx.floats.focus("hover", "diagnostic")) return;
    const at = ctx.cursors.cursors[ctx.cursors.primary].head;
    const problems = diagnosticsMarkdown(diagnosticsAt(ctx, at));
    if (problems !== "")
      ctx.floats.open({ at, markdown: problems, about: "hover" });
    if (!ctx.features.provides("hover")) {
      if (problems !== "") return;
      ctx.error(noLanguageServer(ctx, "hover"));
      return;
    }
    ctx.awaitResult(
      ctx.features.request("hover", { pos: at }),
      (after, answer) => {
        if (answer === null || answer.markdown.trim() === "") {
          if (problems === "") after.error("情報はありません");
          return;
        }
        after.floats.open({
          at,
          about: "hover",
          markdown:
            problems === ""
              ? answer.markdown
              : hoverSections([problems, answer.markdown]),
        });
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
