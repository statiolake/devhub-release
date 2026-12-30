/**
 * How a buffer's diagnostics are drawn (`docs/language-servers.md`, "On
 * screen").
 */

import type { EditorSettingValue } from "../../../model/editorSettings";
import { defineOption } from "../registry";

export interface DiagnosticDrawing {
  readonly underline: boolean;
  readonly signs: boolean;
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
