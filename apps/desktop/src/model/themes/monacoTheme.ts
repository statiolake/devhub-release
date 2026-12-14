/**
 * The Editor's Monaco theme, built from DevHub's theme (`docs/editor.md`
 * "Theme"): the VS Code-shaped colours of `editorRoles.ts` — workbench
 * colours by their VS Code ids, token colours by TextMate scopes — handed
 * to Monaco as a VS Code theme is. The workbench colours go over as they
 * are; each Monarch token takes the rule of the TextMate scope it stands
 * for (`MONARCH_SCOPES`).
 *
 * Pure, and free of `monaco-editor`: the result is structurally Monaco's
 * `IStandaloneThemeData` (the page defines it as is), plus what DevHub draws
 * itself — the block carets and the highlights, as CSS custom properties
 * (`editor/page/editor.css`).
 */

import { contrast, isDark, mix } from "./color.js";
import {
  editorRoles,
  type EditorRoles,
  type TokenColor,
} from "./editorRoles.js";
import type { Theme } from "./theme.js";
import { extensionRoles } from "./extensionRoles.js";

/** One Monaco token rule: colours without their `#`, as Monaco's token theme takes them. */
export interface MonacoTokenRule {
  readonly token: string;
  readonly foreground?: string;
  readonly background?: string;
  readonly fontStyle?: string;
}

/** Monaco's `IStandaloneThemeData`, as a plain value. */
export interface MonacoThemeData {
  readonly base: "vs" | "vs-dark";
  readonly inherit: boolean;
  readonly rules: readonly MonacoTokenRule[];
  readonly colors: Readonly<Record<string, string>>;
}

/** The page's theme: Monaco's, and the colours of what DevHub draws over it. */
export interface EditorTheme {
  readonly monaco: MonacoThemeData;
  /** CSS custom properties for `editor.css`, set on the page's root. */
  readonly properties: Readonly<Record<string, string>>;
}

const bare = (hex: string) => hex.replace(/^#/u, "");

/**
 * Each Monarch token, by the TextMate scope it stands for. A Monaco rule
 * matches its token and every token under it (`keyword` covers
 * `keyword.flow.ts`), so the families are named once; the more specific
 * rows follow their family and win.
 */
export const MONARCH_SCOPES: readonly (readonly [string, string])[] = [
  ["comment", "comment"],
  ["keyword", "keyword"],
  ["storage", "storage"],
  ["string", "string"],
  ["string.escape", "constant.character.escape"],
  ["string.invalid", "invalid"],
  ["regexp", "string.regexp"],
  ["number", "constant.numeric"],
  ["constant", "constant"],
  ["type", "entity.name.type"],
  ["type.identifier", "entity.name.type"],
  ["identifier", "variable"],
  ["variable", "variable"],
  ["variable.predefined", "variable.language"],
  ["predefined", "support.variable"],
  ["function", "entity.name.function"],
  ["delimiter", "punctuation"],
  ["operator", "keyword.operator"],
  ["tag", "entity.name.tag"],
  ["metatag", "meta.preprocessor"],
  ["annotation", "meta.annotation"],
  ["attribute.name", "entity.other.attribute-name"],
  ["attribute.value", "string"],
  ["namespace", "entity.name.namespace"],
  ["invalid", "invalid"],
  // Markdown.
  ["emphasis", "markup.italic"],
  ["strong", "markup.bold"],
  ["header", "markup.heading"],
];

/**
 * Each semantic token by the TextMate scope it stands for, named as
 * Monaco matches them: the type, then its modifiers, dotted
 * (`variable.readonly`; the legend orders the modifiers the theme styles
 * first, `SEMANTIC_TOKEN_MODIFIERS`). The types that share a name with a
 * Monarch token (`type`, `function`, `keyword`, `string` …) are in
 * `MONARCH_SCOPES` already and take the same colour; a rule for one of
 * these wins over the Monarch token under it only where the server says
 * more than the grammar.
 */
export const SEMANTIC_SCOPES: readonly (readonly [string, string])[] = [
  ["class", "entity.name.type"],
  ["enum", "entity.name.type"],
  ["interface", "entity.name.type"],
  ["struct", "entity.name.type"],
  ["typeParameter", "entity.name.type"],
  ["parameter", "variable.parameter"],
  ["property", "variable.other.property"],
  ["enumMember", "constant"],
  ["event", "variable"],
  ["method", "entity.name.function"],
  ["macro", "entity.name.function"],
  ["modifier", "storage"],
  ["decorator", "meta.annotation"],
  // Modifiers: a constant reads as one; the standard library as its kind.
  ["variable.readonly", "constant"],
  ["property.readonly", "constant"],
  ["function.defaultLibrary", "support.function"],
  ["method.defaultLibrary", "support.function"],
  ["class.defaultLibrary", "support.type"],
];

/**
 * The token colour a scope takes, as VS Code picks it: the rule whose
 * scope is the longest prefix of it (`constant.numeric` before
 * `constant`).
 */
export function tokenColorFor(
  rules: readonly TokenColor[],
  scope: string,
): TokenColor | undefined {
  let best: TokenColor | undefined;
  let length = -1;
  for (const rule of rules) {
    for (const prefix of rule.scope) {
      if (
        (scope === prefix || scope.startsWith(`${prefix}.`)) &&
        prefix.length > length
      ) {
        best = rule;
        length = prefix.length;
      }
    }
  }
  return best;
}

function tokenRules(roles: EditorRoles): MonacoTokenRule[] {
  const rules: MonacoTokenRule[] = [
    { token: "", foreground: bare(roles.colors["editor.foreground"]) },
  ];
  for (const [token, scope] of [...MONARCH_SCOPES, ...SEMANTIC_SCOPES]) {
    const rule = tokenColorFor(roles.tokenColors, scope);
    if (rule === undefined) continue;
    rules.push({
      token,
      foreground: bare(rule.foreground),
      ...(rule.fontStyle === undefined ? {} : { fontStyle: rule.fontStyle }),
    });
  }
  return rules;
}

/** `color` over the ground as strong as still leaves the text readable on it. */
function behindText(roles: EditorRoles, color: string, start: number): string {
  const bg = roles.colors["editor.background"];
  const fg = roles.colors["editor.foreground"];
  for (let amount = start; amount > 0.1; amount -= 0.05) {
    const candidate = mix(bg, color, amount);
    if (contrast(fg, candidate) >= 3) return candidate;
  }
  return mix(bg, color, 0.1);
}

const SEVERITIES: ReadonlySet<string> = new Set([
  "error",
  "warning",
  "info",
  "hint",
]);

/** A completion's kind in the colour the buffer gives what it names (Atom's
 *  autocomplete: a function's icon is the functions' colour), from the
 *  token rules: Monaco's `symbolIcon.<kind>Foreground`, as many kinds as
 *  it has, each from the scope that names it. */
const KIND_SCOPES: readonly (readonly [kind: string, scope: string])[] = [
  ["function", "entity.name.function"],
  ["method", "entity.name.function"],
  ["constructor", "entity.name.function"],
  ["event", "entity.name.function"],
  ["class", "entity.name.type"],
  ["interface", "entity.name.type"],
  ["struct", "entity.name.type"],
  ["typeParameter", "entity.name.type"],
  ["enumerator", "entity.name.type"],
  ["module", "entity.name.namespace"],
  ["namespace", "entity.name.namespace"],
  ["package", "entity.name.namespace"],
  ["field", "variable.other.property"],
  ["property", "variable.other.property"],
  ["key", "variable.other.property"],
  ["variable", "variable"],
  ["reference", "variable"],
  ["constant", "constant"],
  ["enumeratorMember", "constant"],
  ["number", "constant.numeric"],
  ["boolean", "constant.language"],
  ["null", "constant.language"],
  ["value", "constant"],
  ["keyword", "keyword"],
  ["operator", "keyword"],
  ["snippet", "keyword"],
  ["string", "string"],
  ["text", "comment"],
  ["file", "comment"],
  ["folder", "comment"],
  ["unit", "constant"],
  ["color", "constant"],
  ["array", "variable"],
  ["object", "variable"],
];

function kindColors(roles: EditorRoles): Record<string, string> {
  const fg = roles.colors["editor.foreground"];
  const colorOf = (scope: string): string =>
    roles.tokenColors.find((rule) => rule.scope.includes(scope))?.foreground ??
    fg;
  return Object.fromEntries(
    KIND_SCOPES.map(([kind, scope]) => [
      `symbolIcon.${kind}Foreground`,
      colorOf(scope),
    ]),
  );
}

export function editorTheme(theme: Theme): EditorTheme {
  const roles = editorRoles(theme);
  const c = roles.colors;
  const bg = c["editor.background"];
  const fg = c["editor.foreground"];
  const clear = "#00000000";
  // Monaco's widgets' colours as Monaco's theme wants them; `editor.css`
  // draws them in the design language's tokens over these.
  const widget = mix(bg, fg, 0.06);
  const accent = c.focusBorder;
  const selected = mix(widget, accent, 0.28);
  const monaco: MonacoThemeData = {
    base: isDark(bg) ? "vs-dark" : "vs",
    inherit: true,
    rules: tokenRules(roles),
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      "editorGutter.background": bg,
      "editorLineNumber.foreground": c["editorLineNumber.foreground"],
      "editorLineNumber.activeForeground":
        c["editorLineNumber.activeForeground"],
      // The current line is a fill, never a frame.
      "editor.lineHighlightBackground": c["editor.lineHighlightBackground"],
      "editor.lineHighlightBorder": clear,
      "editor.selectionBackground": c["editor.selectionBackground"],
      "editor.inactiveSelectionBackground": c["editor.selectionBackground"],
      "editor.selectionHighlightBackground": clear,
      "editor.wordHighlightBackground": clear,
      "editor.findMatchHighlightBackground":
        c["editor.findMatchHighlightBackground"],
      // Insert mode's caret is Monaco's.
      "editorCursor.foreground": c["editorCursor.foreground"],
      "editorCursor.background": c["editorCursor.background"],
      "editorWhitespace.foreground": c["editorWhitespace.foreground"],
      "editorIndentGuide.background1": c["editorIndentGuide.background1"],
      "editorIndentGuide.activeBackground1":
        c["editorIndentGuide.activeBackground1"],
      "editorBracketMatch.background": c["editorBracketMatch.background"],
      "editorBracketMatch.border": clear,
      // Focus is the status line's, never a ring (`docs/editor.md`).
      focusBorder: clear,
      "editor.focusedStackFrameHighlightBackground": clear,
      "scrollbar.shadow": clear,
      "scrollbarSlider.background": `${mix(bg, fg, 0.15)}99`,
      "scrollbarSlider.hoverBackground": `${mix(bg, fg, 0.25)}aa`,
      "scrollbarSlider.activeBackground": `${mix(bg, fg, 0.35)}cc`,
      "editorOverviewRuler.border": clear,
      "widget.shadow": clear,
      // Markers' squiggles in the theme's roles.
      "editorError.foreground": c["editorError.foreground"],
      "editorWarning.foreground": c["editorWarning.foreground"],
      "editorInfo.foreground": c["editorInfo.foreground"],
      "editorHint.foreground": c["editorHint.foreground"],
      // The suggest widget and its details.
      "editorWidget.background": widget,
      "editorWidget.foreground": fg,
      "editorWidget.border": c["editorGroup.border"],
      "editorSuggestWidget.background": widget,
      "editorSuggestWidget.foreground": fg,
      "editorSuggestWidget.border": c["editorGroup.border"],
      "editorSuggestWidget.selectedBackground": selected,
      "editorSuggestWidget.selectedForeground": fg,
      "editorSuggestWidget.highlightForeground": accent,
      "editorSuggestWidget.focusHighlightForeground": accent,
      "list.hoverBackground": mix(widget, fg, 0.06),
      ...kindColors(roles),
      // A diff: the side-by-side diff editor's grounds; the inline
      // view draws the same roles as decorations (the properties below).
      "diffEditor.insertedLineBackground":
        c["diffEditor.insertedLineBackground"],
      "diffEditor.removedLineBackground": c["diffEditor.removedLineBackground"],
      "diffEditor.insertedTextBackground":
        c["diffEditor.insertedTextBackground"],
      "diffEditor.removedTextBackground": c["diffEditor.removedTextBackground"],
      "diffEditor.border": c["editorGroup.border"],
      "diffEditor.diagonalFill": clear,
      // Ghost text: dim, as a comment.
      "editorGhostText.foreground": c["tab.inactiveForeground"],
    },
  };
  return {
    monaco,
    properties: {
      // DevHub's block carets are drawn behind the text: the cursor colour,
      // as far toward the ground as keeps the character readable on it.
      "--devhub-editor-caret": behindText(
        roles,
        c["editorCursor.foreground"],
        0.6,
      ),
      // The hollow caret (a window without the keys) is a line in the cursor
      // colour itself.
      "--devhub-editor-caret-line": c["editorCursor.foreground"],
      "--devhub-editor-highlight": c["editor.findMatchHighlightBackground"],
      "--devhub-editor-incsearch": behindText(
        roles,
        c["editor.findMatchBackground"],
        0.55,
      ),
      "--devhub-editor-yank": behindText(
        roles,
        c["editor.rangeHighlightBackground"],
        0.35,
      ),
      "--devhub-editor-diff-inserted": c["diffEditor.insertedLineBackground"],
      "--devhub-editor-diff-removed": c["diffEditor.removedLineBackground"],
      // An extension's decorations (`editor.decorations`): `ui.theme()`'s
      // roles that are not a severity (a severity is the design language's
      // `--severity-*`, `tokens.css`).
      ...Object.fromEntries(
        Object.entries(extensionRoles(theme))
          .filter(([role]) => !SEVERITIES.has(role))
          .map(([role, color]) => [`--devhub-editor-role-${role}`, color]),
      ),
    },
  };
}
