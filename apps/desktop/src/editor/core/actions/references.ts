/**
 * `grr`, the references to the symbol at the primary cursor as a result
 * list below the window, and `gO`, the buffer's symbols in the page's
 * picker (`docs/editor-extensions.md` "Features, keys and how each is
 * drawn").
 *
 * `grr` always opens the list, even for one reference (`<CR>` on a line
 * opens it); the declaration is included. No answer is `E: <server>: no
 * references found`; a server's error is the command's. Without a server
 * for the feature each says so (`E: no language server for rust provides
 * references`).
 */

import { noLanguageServer } from "../languageFeatures";
import { showLocationList } from "../locations";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";

export const references = defineAction({
  id: "references",
  keys: ["grr"],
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
          after.error(`E: ${pending.server}: no references found`);
          return;
        }
        showLocationList(
          after,
          `references: ${String(locations.length)} locations`,
          locations,
        );
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});

export const documentSymbols = defineAction({
  id: "documentSymbols",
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
          after.error(`E: ${pending.server}: no symbols found`);
          return;
        }
        after.symbols.open(symbols);
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
