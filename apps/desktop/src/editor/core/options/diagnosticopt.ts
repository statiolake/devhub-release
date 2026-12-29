/**
 * `editor.diagnostics.*`: how a buffer's diagnostics are drawn
 * (`docs/language-servers.md` "What the client does"), DevHub's settings
 * standing for Neovim's `vim.diagnostic.config()` handlers:
 *
 * - `editor.diagnostics.underline`: the range is underlined in its
 *   severity's role (Monaco's markers' squiggle);
 * - `editor.diagnostics.signs`: the severity's icon (`.mac-severity`,
 *   `docs/design-language.md`) in a column at the window's left, shown
 *   while the buffer has any (Neovim's `'signcolumn'` `auto`);
 * - `editor.diagnostics.virtual_text`: at the end of each line with
 *   diagnostics (`all`), or of the cursor's line alone (`current_line`,
 *   Neovim's `virtual_text = { current_line = true }`), the worst one's
 *   icon and message in its severity and `+N` for the others; `off`: none.
 *
 * The defaults are Neovim's: underline and signs, no virtual text. The
 * status bar's count and `gd` are always there. The page reads them
 * per buffer (`page/diagnosticsDrawn.ts`, `page/markers.ts`).
 */

import type { EditorSettingValue } from "../../../model/editorSettings";
import { defineOption } from "../registry";

/** What `editor.diagnostics.*` ask to be drawn. */
export interface DiagnosticDrawing {
  readonly underline: boolean;
  readonly signs: boolean;
  /** No virtual text, on every line with diagnostics, or on the cursor's line alone. */
  readonly virtualText: EditorSettingValue<"editor.diagnostics.virtual_text">;
}

export const diagnosticUnderline = defineOption({
  setting: "editor.diagnostics.underline",
});

export const diagnosticSigns = defineOption({
  setting: "editor.diagnostics.signs",
});

export const diagnosticVirtualText = defineOption({
  setting: "editor.diagnostics.virtual_text",
});
