/**
 * `ui.theme()`'s roles (`docs/extensions.md`, "The API"): the colour
 * of each `Role` of `@devhub/api` in the theme being worn, from the Editor's
 * own roles (`editorRoles.ts`) so an extension's decoration reads as the
 * Editor's diagnostics and syntax do.
 */

import type { Role } from "../../../../../packages/extension-api/devhub.js";
import { editorRoles } from "./editorRoles.js";
import type { Theme } from "./theme.js";

export function extensionRoles(theme: Theme): Record<Role, string> {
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
