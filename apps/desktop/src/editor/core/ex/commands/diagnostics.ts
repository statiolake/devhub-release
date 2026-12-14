/**
 * `:diagnostics`: every file's diagnostics in the Workspace as a result
 * list below the window (`docs/editor-extensions.md` "Diagnostics on
 * screen"), as Neovim's `vim.diagnostic.setqflist()` puts them in the
 * quickfix list (its right-click menu's "Show All Diagnostics"). The
 * language servers' (`ExContext.lsp`, `LspHost.diagnostics`: what they
 * published, open in the Editor or not) and the extensions'. Each line is
 * `path:line:column:severity: message (source code)` (`<CR>` on it opens
 * the place), the files by path, each file's by where they start, the
 * worst first. None is said, not an error. Neovim has no key for it, and
 * neither has DevHub (the Editor's right-click menu has the item).
 */

import {
  diagnosticWho,
  SEVERITY_WORDS,
  type Diagnostic,
  type Location,
} from "../../languageFeatures";
import { showLocationList } from "../../locations";
import { DEADLINE_MS } from "../../pending";
import { defineEx } from "../../registry";

/** A diagnostic as a result list line's text: one line, its severity first. */
export function diagnosticListText(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `${SEVERITY_WORDS[d.severity]}: ${d.message.replace(/\s*\n\s*/gu, " ")}${who === "" ? "" : ` (${who})`}`;
}

export const diagnostics = defineEx({
  name: "diagnostics",
  title: "ワークスペースの診断を結果リストで一覧する",
  bar: true,
  args: "none",
  run(ctx) {
    const host = ctx.lsp;
    let asked: ReturnType<typeof host.diagnostics> | undefined;
    ctx.awaitResult(
      {
        server: "DevHub",
        what: "diagnostics",
        get settled() {
          asked ??= host.diagnostics();
          return asked;
        },
        cancel: () => undefined,
      },
      (after, files) => {
        const all = files.flatMap(({ file, diagnostics: list }) =>
          list.map((d) => ({ file, d })),
        );
        if (all.length === 0) {
          after.message("ワークスペースに診断はありません");
          return;
        }
        const locations: Location[] = all.map(({ file, d }) => ({
          file,
          range: d.range,
        }));
        showLocationList(
          after,
          `診断: ${String(all.length)} 件`,
          locations,
          all.map(({ d }) => diagnosticListText(d)),
        );
      },
      { deadlineMs: DEADLINE_MS.long },
    );
  },
});
