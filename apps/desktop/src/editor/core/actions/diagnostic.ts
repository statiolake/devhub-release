/**
 * `gd` (`docs/language-servers.md` "Features, keys and how each is drawn").
 * What a diagnostic says is here once, for it, for a jump to one
 * (`motions/diagnostic.ts`) and for `K` (`hover.ts`).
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
import { spanHas } from "../lineSpans";
import { lastLineOf } from "../targets";
import {
  primaryOf,
  posEquals,
  strictlyBetween,
  rangeEnd,
  rangeStart,
  type Pos,
} from "../types";

export function diagnosticMarkdown(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `**${SEVERITY_WORDS[d.severity]}**${who === "" ? "" : ` · ${plainMarkdown(who)}`}\n\n${plainMarkdown(d.message)}`;
}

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

export function diagnosticsMarkdown(list: readonly Diagnostic[]): string {
  return hoverSections(list.map(diagnosticMarkdown));
}

function onLine(ctx: CommandContext, at: Pos): readonly Diagnostic[] {
  return ctx.features.diagnostics().filter(({ range }) =>
    spanHas(
      {
        start: range.startLineNumber,
        end: lastLineOf(rangeStart(range), rangeEnd(range)),
      },
      at.lineNumber,
    ),
  );
}

/** An empty range is where it starts. */
export function diagnosticsAt(
  ctx: CommandContext,
  at: Pos,
): readonly Diagnostic[] {
  return ctx.features.diagnostics().filter(({ range }) => {
    const start = rangeStart(range);
    const end = rangeEnd(range);
    return posEquals(at, start) || strictlyBetween(at, start, end);
  });
}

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
