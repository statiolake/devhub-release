/**
 * What a language server's table (`[editor.language_servers.*]`) may say, for
 * the settings that check it and the extension host that goes by it.
 */

import { isOneOf } from "./oneOf.js";

/**
 * A feature a server's `disable` may name (`[editor.language_servers.*]`):
 * LSP's `textDocument` client capabilities, synchronisation and diagnostics
 * aside. A switched-off one is left out of the capabilities the server is
 * told, and DevHub never asks it of that server; several DevHub asks of no
 * server yet (`inlayHint`, `codeLens`, `documentHighlight`, …), which are
 * off already and stay off when DevHub has them.
 */
export const LSP_CLIENT_FEATURES = [
  "callHierarchy",
  "codeAction",
  "codeLens",
  "colorProvider",
  "completion",
  "declaration",
  "definition",
  "documentHighlight",
  "documentLink",
  "documentSymbol",
  "foldingRange",
  "formatting",
  "hover",
  "implementation",
  "inlayHint",
  "inlineCompletion",
  "inlineValue",
  "linkedEditingRange",
  "moniker",
  "onTypeFormatting",
  "rangeFormatting",
  "references",
  "rename",
  "selectionRange",
  "semanticTokens",
  "signatureHelp",
  "typeDefinition",
  "typeHierarchy",
] as const;

export type LspClientFeature = (typeof LSP_CLIENT_FEATURES)[number];

/**
 * Whether a `root_markers` entry is a glob (`*.csproj`): it holds one of
 * `*?[{`. It is one name, matched against a directory's entries with
 * `extensionHost/lsp/glob.ts` (LSP's glob syntax).
 */
export function isRootMarkerGlob(marker: string): boolean {
  return /[*?[{]/u.test(marker);
}

export function isLspClientFeature(name: string): name is LspClientFeature {
  return isOneOf(LSP_CLIENT_FEATURES, name);
}
