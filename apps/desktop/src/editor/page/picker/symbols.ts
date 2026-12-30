/**
 * `gO`'s rows (`docs/language-servers.md` "Features, keys and how each is
 * drawn").
 */

import type { DocumentSymbol } from "../../../model/languageRequests";
import type { FoundItem } from "./model";

type SymbolItem = Extract<FoundItem, { kind: "symbol" }>;

/**
 * In the order they came, a container before its children, whose `container`
 * names all of theirs (`S.f`).
 */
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
