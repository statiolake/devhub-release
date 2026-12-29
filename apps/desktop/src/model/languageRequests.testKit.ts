import type { Location } from "./languageRequests.js";
/** A whole one of what `model/languageRequests.ts` declares, for the tests that make them. */

import type { Diagnostic, DocumentSymbol } from "./languageRequests.js";

/** A whole `DocumentSymbol`: a test names what its case is about. */
export const aDocumentSymbol = (
  over: Pick<DocumentSymbol, "range" | "selectionRange"> &
    Partial<DocumentSymbol>,
): DocumentSymbol => ({
  name: "S",
  kind: "struct",
  ...over,
});

/** What a server says of the one character at `line`:`column`. */
export const aDiagnostic = (
  line: number,
  column: number,
  severity: Diagnostic["severity"],
  message: string,
  extra: Partial<Diagnostic> = {},
): Diagnostic => ({
  range: {
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column + 1,
  },
  severity,
  message,
  ...extra,
});

/** One character of a file, by default `/w/a.rs`. */
export const aLocation = (
  line: number,
  column: number,
  path = "/w/a.rs",
): Location => ({
  file: { on: "machine", path },
  range: {
    startLineNumber: line,
    startColumn: column,
    endLineNumber: line,
    endColumn: column + 1,
  },
});
