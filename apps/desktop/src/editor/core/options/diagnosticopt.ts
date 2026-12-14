/**
 * `editor.diagnostics.*`: how a buffer's diagnostics are drawn
 * (`docs/editor-extensions.md` "Diagnostics on screen"), DevHub's settings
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
 * status bar's count and `CTRL-W d` are always there. The page reads them
 * per buffer (`page/controller.ts`, `page/markers.ts`).
 */

import { defineOption } from "../registry";

/** What `editor.diagnostics.*` ask to be drawn. */
export interface DiagnosticDrawing {
  readonly underline: boolean;
  readonly signs: boolean;
  /** No virtual text, on every line with diagnostics, or on the cursor's line alone. */
  readonly virtualText: "off" | "all" | "current_line";
}

export const diagnosticUnderline = defineOption<boolean>({
  setting: "editor.diagnostics.underline",
});

export const diagnosticSigns = defineOption<boolean>({
  setting: "editor.diagnostics.signs",
});

export const diagnosticVirtualText = defineOption<string>({
  setting: "editor.diagnostics.virtual_text",
});
