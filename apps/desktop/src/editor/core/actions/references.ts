/**
 * `references`: the references to the symbol at the primary cursor as a result
 * list below the window, and `documentSymbols`, the buffer's symbols in the page's
 * picker (`docs/language-servers.md` "Features, keys and how each is
 * drawn").
 *
 * The list always opens, even for one reference (`<CR>` on a line
 * opens it); the declaration is included. No answer is `<server>: 参照が見つかりません`; a server's error is the
 * command's. Without a server for the feature each says so
 * (`rust の言語サーバーはどれも参照を提供していません`).
 */

import { uncoded } from "../../../model/vimErrors";
import { serves } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import { go } from "./definition";

export const references = defineAction({
  id: "references",
  title: "参照を一覧で表示",
  english: "List References",
  keys: ["gr"],
  run: (ctx) => go(ctx, "references", { list: "always" }),
});

export const documentSymbols = defineAction({
  id: "documentSymbols",
  title: "ファイルのシンボルを一覧で表示",
  english: "List Document Symbols",
  keys: ["gO"],
  run(ctx) {
    if (!serves(ctx, "documentSymbol")) return;
    const pending = ctx.features.request("documentSymbol", {});
    ctx.awaitResult(
      pending,
      (after, symbols) => {
        if (symbols.length === 0) {
          after.error(uncoded(`${pending.server}: シンボルが見つかりません`));
          return;
        }
        after.pickers.symbols(symbols);
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
