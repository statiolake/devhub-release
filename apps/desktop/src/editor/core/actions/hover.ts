/**
 * `K` (`docs/language-servers.md` "Features, keys and how each is drawn"). The
 * diagnostics the cursor stands on come first, over the hover, as in VS Code's:
 * they are there at once, whatever the server answers, or with none that gives
 * hovers.
 */

import { uncoded } from "../../../model/vimErrors";
import { primaryOf } from "../types";
import { hoverSections } from "../../../model/languageRequests";
import { serves } from "../languageFeatures";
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
    const at = primaryOf(ctx.cursors).head;
    const problems = diagnosticsMarkdown(diagnosticsAt(ctx, at));
    if (problems !== "")
      ctx.floats.open({ at, markdown: problems, about: "hover" });
    // What the line's problems say needs no word of a hover nobody gives.
    if (problems !== "" && !ctx.features.provides("hover")) return;
    if (!serves(ctx, "hover")) return;
    ctx.awaitResult(
      ctx.features.request("hover", { pos: at }),
      (after, answer) => {
        if (answer === null || answer.markdown.trim() === "") {
          if (problems === "") after.error(uncoded("情報はありません"));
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
      { deadline: { kind: "after", ms: DEADLINE_MS.short } },
    );
  },
});
