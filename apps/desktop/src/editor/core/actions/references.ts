/**
 * `references` and `documentSymbols` (`docs/language-servers.md` "Features,
 * keys and how each is drawn"). The list of references always opens, even for
 * one; the declaration is included.
 */

import { notFound, serves } from "../languageFeatures";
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
          after.error(notFound(pending.server, "シンボル"));
          return;
        }
        after.pickers.symbols(symbols);
      },
      { deadline: { kind: "after", ms: DEADLINE_MS.short } },
    );
  },
});
