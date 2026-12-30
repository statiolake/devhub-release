/**
 * `ui.theme()`'s roles (`docs/extensions.md`, "The API"), from the Editor's own
 * (`editorRoles.ts`) so an extension's decoration reads as the Editor's
 * diagnostics and syntax do.
 */

import type { Role } from "../../../../../packages/extension-api/devhub.js";
import { editorRoles, scopeColour } from "./editorRoles.js";
import type { Theme } from "./theme.js";

export function extensionRoles(theme: Theme): Record<Role, string> {
  const roles = editorRoles(theme);
  const { colors } = roles;
  const green = scopeColour(roles, "string");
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
