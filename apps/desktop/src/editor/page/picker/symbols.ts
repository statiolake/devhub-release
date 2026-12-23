/**
 * `gO`'s rows (`docs/language-servers.md` "Features, keys and how each is
 * drawn"): a buffer's symbols as VS Code's Go to Symbol lists them, in
 * document order, a nested symbol after its container with the container's
 * name beside it. The picker (`pickers.ts` `showSymbols`) ranks them by
 * name with the fuzzy matcher; `<CR>` opens the file at the symbol's name.
 */

import type { DocumentSymbol } from "../../../model/languageRequests";
import type { FoundItem } from "./model";

type SymbolItem = Extract<FoundItem, { kind: "symbol" }>;

/** The symbols and their children as rows, a container first, in the order they came. */
export function symbolItems(
  symbols: readonly DocumentSymbol[],
  path: string,
): SymbolItem[] {
  const out: SymbolItem[] = [];
  const walk = (list: readonly DocumentSymbol[], container?: string): void => {
    for (const symbol of list) {
      out.push({
        kind: "symbol",
        name: symbol.name,
        symbolKind: symbol.kind,
        ...(symbol.detail === undefined ? {} : { detail: symbol.detail }),
        ...(container === undefined ? {} : { container }),
        line: symbol.selectionRange.startLineNumber,
        column: symbol.selectionRange.startColumn,
        path,
      });
      if (symbol.children !== undefined)
        walk(
          symbol.children,
          container === undefined ? symbol.name : `${container}.${symbol.name}`,
        );
    }
  };
  walk(symbols);
  return out;
}
