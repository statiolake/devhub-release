/**
 * `editor.lsp_trace`: whether the hosts record the language servers'
 * messages from the start (`docs/editor-extensions.md` "The LSP trace"),
 * not only while `:lsp trace` is open. A DevHub option, not Vim's. The page
 * tells the hosts (`page/lspTrace/store.ts`).
 */

import { defineOption } from "../registry";

export const lsptrace = defineOption<boolean>({
  setting: "editor.lsp_trace",
});
