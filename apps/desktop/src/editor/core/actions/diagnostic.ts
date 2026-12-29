/**
 * `gd`: the diagnostics of the cursor's line in a float
 * (`docs/language-servers.md` "Features, keys and how each is drawn"), as
 * Neovim's `vim.diagnostic.open_float` shows the line's. Again, while the
 * float is open, it gives it the keys. With no server for the buffer it says
 * so; a line with none says 「カーソル位置に診断はありません」. What a diagnostic
 * says is here once, for it, for a jump to one (`motions/diagnostic.ts`) and
 * for `K` (`hover.ts`).
 */

import { uncoded } from "../../../model/vimErrors";
import type { CommandContext } from "../context";
import type { Diagnostic } from "../../../model/languageRequests";
import {
  diagnosticWho,
  hoverSections,
  SEVERITY_WORDS,
} from "../../../model/languageRequests";
import { plainMarkdown } from "../../../model/markdownCode";
import { serves } from "../languageFeatures";
import { defineAction } from "../registry";
import { lastLineOf } from "../targets";
import {
  primaryOf,
  comparePos,
  strictlyBetween,
  rangeEnd,
  rangeStart,
  type Pos,
} from "../types";

/** One diagnostic as Markdown: its severity and who said it, then its message. */
export function diagnosticMarkdown(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `**${SEVERITY_WORDS[d.severity]}**${who === "" ? "" : ` · ${plainMarkdown(who)}`}\n\n${plainMarkdown(d.message)}`;
}

/** The float that says `here`, the diagnostics at `at`. */
export function openDiagnostics(
  ctx: Pick<CommandContext, "floats">,
  at: Pos,
  here: readonly Diagnostic[],
): void {
  ctx.floats.open({
    at,
    markdown: diagnosticsMarkdown(here),
    about: "diagnostic",
    prefer: "below",
  });
}

/** Several diagnostics as one float's Markdown, a rule between them. */
export function diagnosticsMarkdown(list: readonly Diagnostic[]): string {
  return hoverSections(list.map(diagnosticMarkdown));
}

/** The diagnostics of `at`'s line. */
function onLine(ctx: CommandContext, at: Pos): readonly Diagnostic[] {
  return ctx.features
    .diagnostics()
    .filter(
      ({ range }) =>
        range.startLineNumber <= at.lineNumber &&
        at.lineNumber <= lastLineOf(rangeStart(range), rangeEnd(range)),
    );
}

/** The diagnostics `at` stands on; an empty range is where it starts. */
export function diagnosticsAt(
  ctx: CommandContext,
  at: Pos,
): readonly Diagnostic[] {
  return ctx.features.diagnostics().filter(({ range }) => {
    const start = rangeStart(range);
    const end = rangeEnd(range);
    return comparePos(at, start) === 0 || strictlyBetween(at, start, end);
  });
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
    if (ctx.floats.focus("diagnostic")) return;
    if (!serves(ctx, "diagnostics")) return;
    const at = primaryOf(ctx.cursors).head;
    const here = onLine(ctx, at);
    if (here.length === 0) {
      ctx.error(uncoded("カーソル位置に診断はありません"));
      return;
    }
    openDiagnostics(ctx, at, here);
  },
});
