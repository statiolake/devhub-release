/**
 * `CTRL-W d`: the diagnostics of the cursor's line in a float
 * (`docs/editor-extensions.md` "Features, keys and how each is drawn"), as
 * Neovim's `vim.diagnostic.open_float` shows the line's. Again, while the
 * float is open, it gives it the keys. With no server for the buffer it says
 * so; a line with none says `No diagnostics at the cursor`.
 */

import type { Diagnostic } from "../languageFeatures";
import {
  diagnosticWho,
  noLanguageServer,
  SEVERITY_WORDS,
} from "../languageFeatures";
import { defineAction } from "../registry";

/** One diagnostic as Markdown: its severity and who said it, then its message. */
export function diagnosticMarkdown(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `**${SEVERITY_WORDS[d.severity]}**${who === "" ? "" : ` · ${who}`}\n\n${d.message}`;
}

/** The Workspace's diagnostics in a result list: what `:diagnostics` runs. */
export const diagnosticsList = defineAction({
  id: "diagnosticsList",
  title: "ワークスペースの診断を一覧で表示",
  english: "List Workspace Diagnostics",
  keys: ["gp"],
  run(ctx) {
    ctx.runEx("diagnostics");
  },
});

export const diagnosticFloat = defineAction({
  id: "diagnosticFloat",
  title: "カーソル行の診断を表示",
  english: "Show Line Diagnostics",
  keys: ["gd", "g;"],
  run(ctx) {
    if (ctx.floats.focus()) return;
    if (!ctx.features.provides("diagnostics")) {
      ctx.error(noLanguageServer(ctx.language.id, "diagnostics"));
      return;
    }
    const at = ctx.cursors.cursors[ctx.cursors.primary].head;
    const here = ctx.features.diagnostics().filter(
      (d) =>
        d.range.startLineNumber <= at.lineNumber &&
        // The range's end is exclusive: one ending at a line's start stops before it.
        at.lineNumber <=
          (d.range.endColumn === 1 &&
          d.range.endLineNumber > d.range.startLineNumber
            ? d.range.endLineNumber - 1
            : d.range.endLineNumber),
    );
    if (here.length === 0) {
      ctx.message("カーソル位置に診断はありません");
      return;
    }
    ctx.floats.open({
      at,
      markdown: here.map(diagnosticMarkdown).join("\n\n---\n\n"),
      prefer: "below",
    });
  },
});
