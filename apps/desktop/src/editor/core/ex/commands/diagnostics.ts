/**
 * `:diagnostics`: every file's diagnostics in the Workspace as a result
 * list below the window (`docs/language-servers.md` "What the client
 * does"), as Neovim's `vim.diagnostic.setqflist()` puts them in the
 * quickfix list (its right-click menu's "Show All Diagnostics"). The
 * language servers' (`ExContext.lsp`, `LspHost.diagnostics`: what they
 * published, open in the Editor or not) and the extensions'. Each line is
 * `path:line:column:severity: message (source code)` (`<CR>` on it opens
 * the place), the files by path, each file's by where they start, the
 * worst first. None is said, not an error. The action `diagnosticsList`
 * runs it.
 */

import {
  diagnosticWho,
  SEVERITY_WORDS,
  type Diagnostic,
  type Location,
} from "../../../../model/languageRequests";
import { serversUntrusted } from "../../languageFeatures";
import { showLocationList } from "../../locations";
import { DEADLINE_MS } from "../../pending";
import { defineEx } from "../../registry";
import { diagnosticFloat } from "../../actions/diagnostic";

/** A diagnostic as a result list line's text, its severity first. */
export function diagnosticListText(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `${SEVERITY_WORDS[d.severity]}: ${d.message}${who === "" ? "" : ` (${who})`}`;
}

/**
 * `:diagnostic`: the diagnostics at the cursor, in a float (the action
 * `diagnosticFloat`, on `gd` and `g;`); this is how the Editor's menu
 * reaches it.
 */
export const diagnostic = defineEx({
  name: "diagnostic",
  title: "カーソル位置の診断を表示する",
  english: "Show the diagnostic at the cursor",
  bar: true,
  args: "none",
  run(ctx) {
    diagnosticFloat.run(ctx, 1);
  },
});

export const diagnostics = defineEx({
  name: "diagnostics",
  title: "ワークスペースの診断を結果リストで一覧する",
  english: "List the workspace's diagnostics in the result list",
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
          after.message(
            serversUntrusted(after.features) ??
              "ワークスペースに診断はありません",
          );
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
