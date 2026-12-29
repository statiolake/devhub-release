/**
 * What a language server's table (`[editor.language_servers.*]`) may say, for
 * the settings that check it and the extension host that goes by it.
 */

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
 * Whether `text` is a glob of LSP's (`extensionHost/lsp/glob.ts`), not a name
 * as it is: it holds one of the characters that begin a pattern, `*?[{`. A
 * `root_markers` entry that is one (`*.csproj`) is one name, matched against
 * a directory's entries.
 */
export function isGlob(text: string): boolean {
  return /[*?[{]/u.test(text);
}
