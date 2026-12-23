/**
 * The Editor's colours for code drawn outside it (`ShellPalette.code`): an
 * extension's web frame that draws a diff or a listing of its own draws it in
 * these (`--dh-code-*`, `docs/extensions.md`, "The UI parts"), so it reads as
 * the same file does in the Editor.
 */

import type { CodeColor } from "../palette.js";
import { editorRoles } from "./editorRoles.js";
import { tokenColorFor } from "./monacoTheme.js";
import type { Theme } from "./theme.js";

/** The TextMate scope each syntax colour is the colour of. */
const SCOPES = {
  comment: "comment",
  keyword: "keyword",
  string: "string",
  number: "constant.numeric",
  type: "entity.name.type",
  function: "entity.name.function",
  variable: "variable",
  property: "variable.other.property",
  escape: "constant.character.escape",
  tag: "entity.name.tag",
  meta: "meta.annotation",
  punctuation: "punctuation",
} as const;

export function codeColors(theme: Theme): Record<CodeColor, string> {
  const { colors, tokenColors } = editorRoles(theme);
  const syntax = Object.fromEntries(
    Object.entries(SCOPES).map(([name, scope]) => [
      name,
      tokenColorFor(tokenColors, scope)?.foreground ??
        colors["editor.foreground"],
    ]),
  ) as Record<keyof typeof SCOPES, string>;
  return {
    ...syntax,
    "added-line": colors["diffEditor.insertedLineBackground"],
    "removed-line": colors["diffEditor.removedLineBackground"],
    "added-text": colors["diffEditor.insertedTextBackground"],
    "removed-text": colors["diffEditor.removedTextBackground"],
    "line-number": colors["editorLineNumber.foreground"],
    "line-number-current": colors["editorLineNumber.activeForeground"],
    "current-line": colors["editor.lineHighlightBackground"],
    match: colors["editor.findMatchHighlightBackground"],
    "match-current": colors["editor.findMatchBackground"],
    selection: colors["editor.selectionBackground"],
  };
}
