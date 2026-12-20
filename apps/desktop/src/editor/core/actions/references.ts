/**
 * `gr`, the references to the symbol at the primary cursor as a result
 * list below the window, and `gO`, the buffer's symbols in the page's
 * picker (`docs/editor-extensions.md` "Features, keys and how each is
 * drawn").
 *
 * `gr` always opens the list, even for one reference (`<CR>` on a line
 * opens it); the declaration is included. No answer is `E: <server>: 参照が見つかりません`; a server's error is the
 * command's. Without a server for the feature each says so
 * (`E: rust の言語サーバーはどれも参照を提供していません`).
 */

import { noLanguageServer } from "../languageFeatures";
import { showLocationList } from "../locations";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";

export const references = defineAction({
  id: "references",
  title: "参照を一覧で表示",
  english: "List References",
  keys: ["gr"],
  run(ctx) {
    if (!ctx.features.provides("references")) {
      ctx.error(noLanguageServer(ctx.language.id, "references"));
      return;
    }
    const head = ctx.cursors.cursors[ctx.cursors.primary].head;
    const pending = ctx.features.request("references", {
      pos: head,
      includeDeclaration: true,
    });
    ctx.awaitResult(
      pending,
      (after, locations) => {
        if (locations.length === 0) {
          after.error(`E: ${pending.server}: 参照が見つかりません`);
          return;
        }
        showLocationList(
          after,
          `参照: ${String(locations.length)} 箇所`,
          locations,
        );
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});

export const documentSymbols = defineAction({
  id: "documentSymbols",
  title: "ファイルのシンボルを一覧で表示",
  english: "List Document Symbols",
  keys: ["gO"],
  run(ctx) {
    if (!ctx.features.provides("documentSymbol")) {
      ctx.error(noLanguageServer(ctx.language.id, "documentSymbol"));
      return;
    }
    const pending = ctx.features.request("documentSymbol", {});
    ctx.awaitResult(
      pending,
      (after, symbols) => {
        if (symbols.length === 0) {
          after.error(`E: ${pending.server}: シンボルが見つかりません`);
          return;
        }
        after.pickers.symbols(symbols);
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
