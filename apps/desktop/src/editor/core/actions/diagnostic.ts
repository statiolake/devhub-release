/**
 * `gd`: the diagnostics of the cursor's line in a float
 * (`docs/language-servers.md` "Features, keys and how each is drawn"), as
 * Neovim's `vim.diagnostic.open_float` shows the line's. Again, while the
 * float is open, it gives it the keys. With no server for the buffer it says
 * so; a line with none says `No diagnostics at the cursor`. What a diagnostic
 * says is here once, for it, for a jump to one (`motions/diagnostic.ts`) and
 * for `K` (`hover.ts`).
 */

import type { CommandContext } from "../context";
import type { Diagnostic } from "../../../model/languageRequests";
import {
  diagnosticWho,
  hoverSections,
  SEVERITY_WORDS,
} from "../../../model/languageRequests";
import { noLanguageServer } from "../languageFeatures";
import { defineAction } from "../registry";
import { lastLineOf } from "../targets";
import { comparePos, rangeEnd, rangeStart, type Pos } from "../types";

/** One diagnostic as Markdown: its severity and who said it, then its message. */
export function diagnosticMarkdown(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `**${SEVERITY_WORDS[d.severity]}**${who === "" ? "" : ` · ${plainMarkdown(who)}`}\n\n${plainMarkdown(d.message)}`;
}

/** Plain text (a message is no Markdown: `__init__`, `list[str]`) as Markdown that shows it as it is, line by line. */
export function plainMarkdown(text: string): string {
  return text
    .replace(/[\\`*_[\]<>#|~&$]/gu, (c) => `\\${c}`)
    .replace(/\n/gu, "\\\n");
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
    return (
      comparePos(at, start) === 0 ||
      (comparePos(start, at) < 0 && comparePos(at, end) < 0)
    );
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
    if (!ctx.features.provides("diagnostics")) {
      ctx.error(noLanguageServer(ctx, "diagnostics"));
      return;
    }
    const at = ctx.cursors.cursors[ctx.cursors.primary].head;
    const here = onLine(ctx, at);
    if (here.length === 0) {
      ctx.error("カーソル位置に診断はありません");
      return;
    }
    ctx.floats.open({
      at,
      markdown: diagnosticsMarkdown(here),
      about: "diagnostic",
      prefer: "below",
    });
  },
});
