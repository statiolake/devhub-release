/**
 * `:diagnostics` (`docs/language-servers.md` "What the client does"), as
 * Neovim's `vim.diagnostic.setqflist()` puts them in the quickfix list. The
 * servers' are what they published, open in the Editor or not.
 */

import { grouped } from "../../../../model/amounts";
import {
  diagnosticWho,
  SEVERITY_WORDS,
  type Diagnostic,
  type Location,
} from "../../../../model/languageRequests";
import { serversUntrusted } from "../../languageFeatures";
import { showLocationList } from "../../locations";
import { DEADLINE_MS, askLater } from "../../pending";
import { defineEx } from "../../registry";
import { diagnosticFloat } from "../../actions/diagnostic";

export function diagnosticListText(d: Diagnostic): string {
  const who = diagnosticWho(d);
  return `${SEVERITY_WORDS[d.severity]}: ${d.message}${who === "" ? "" : ` (${who})`}`;
}

/** This is how the Editor's menu reaches the action `diagnosticFloat`. */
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
    ctx.awaitResult(
      askLater("diagnostics", () => host.diagnostics()),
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
          `診断: ${grouped(all.length)} 件`,
          locations,
          all.map(({ d }) => diagnosticListText(d)),
        );
      },
      { deadline: { kind: "after", ms: DEADLINE_MS.long } },
    );
  },
});
