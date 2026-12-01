/**
 * `ui.theme()`'s roles (`docs/editor-extensions.md`, "The API"): the colour
 * of each `Role` of `@devhub/api` in the theme being worn, from the Editor's
 * own roles (`editorRoles.ts`) so an extension's decoration reads as the
 * Editor's diagnostics and syntax do.
 */

import { editorRoles } from "./editorRoles.js";
import type { Theme } from "./theme.js";

export type ExtensionRole =
  | "error"
  | "warning"
  | "info"
  | "hint"
  | "added"
  | "removed"
  | "changed"
  | "accent";

export function extensionRoles(theme: Theme): Record<ExtensionRole, string> {
  const { colors, tokenColors } = editorRoles(theme);
  const green =
    tokenColors.find((rule) => rule.scope.includes("string"))?.foreground ??
    colors["editor.foreground"];
  return {
    error: colors["editorError.foreground"],
    warning: colors["editorWarning.foreground"],
    info: colors["editorInfo.foreground"],
    hint: colors["editorHint.foreground"],
    added: green,
    removed: colors["editorError.foreground"],
    changed: colors["editorWarning.foreground"],
    accent: colors.focusBorder,
  };
}
