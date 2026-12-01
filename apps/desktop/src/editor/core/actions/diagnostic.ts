/**
 * `CTRL-W d`: the diagnostics of the cursor's line in a float
 * (`docs/editor-extensions.md` "Features, keys and how each is drawn"), as
 * Neovim's `vim.diagnostic.open_float` shows the line's. Again, while the
 * float is open, it gives it the keys. With no server for the buffer it says
 * so; a line with none says `No diagnostics at the cursor`.
 */

import type { Diagnostic } from "../languageFeatures";
import { noLanguageServer } from "../languageFeatures";
import { defineAction } from "../registry";

const SEVERITY: Readonly<Record<Diagnostic["severity"], string>> = {
  error: "Error",
  warning: "Warning",
  info: "Info",
  hint: "Hint",
};

/** One diagnostic as Markdown: its severity and who said it, then its message. */
export function diagnosticMarkdown(d: Diagnostic): string {
  const who = [d.source, d.code === undefined ? undefined : `(${d.code})`]
    .filter((one) => one !== undefined)
    .join("");
  return `**${SEVERITY[d.severity]}**${who === "" ? "" : ` · ${who}`}\n\n${d.message}`;
}

export const diagnosticFloat = defineAction({
  id: "diagnosticFloat",
  keys: ["<C-w>d", "<C-w><C-d>"],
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
      ctx.message("No diagnostics at the cursor");
      return;
    }
    ctx.floats.open({
      at,
      markdown: here.map(diagnosticMarkdown).join("\n\n---\n\n"),
      prefer: "below",
    });
  },
});
