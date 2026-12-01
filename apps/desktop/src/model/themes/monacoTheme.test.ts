import { describe, expect, it } from "vitest";
import { contrast, isDark } from "./color.js";
import { editorRoles } from "./editorRoles.js";
import {
  editorTheme,
  MONARCH_SCOPES,
  SEMANTIC_SCOPES,
  tokenColorFor,
} from "./monacoTheme.js";
import { builtinThemes } from "./theme.js";

const ruleFor = (theme: ReturnType<typeof editorTheme>, token: string) =>
  theme.monaco.rules.find((rule) => rule.token === token);

describe("the Editor's Monaco theme", () => {
  it("gives each Monarch token the colour of the TextMate scope it stands for", () => {
    for (const theme of builtinThemes()) {
      const roles = editorRoles(theme);
      const editor = editorTheme(theme);
      for (const [token, scope] of MONARCH_SCOPES) {
        const rule = tokenColorFor(roles.tokenColors, scope);
        expect(`#${ruleFor(editor, token)?.foreground}`, token).toBe(
          rule?.foreground,
        );
        expect(ruleFor(editor, token)?.fontStyle, token).toBe(rule?.fontStyle);
      }
      expect(`#${ruleFor(editor, "")?.foreground}`).toBe(
        roles.colors["editor.foreground"],
      );
    }
  });

  it("gives each semantic token the colour of the TextMate scope it stands for", () => {
    for (const theme of builtinThemes()) {
      const roles = editorRoles(theme);
      const editor = editorTheme(theme);
      for (const [token, scope] of SEMANTIC_SCOPES) {
        const rule = tokenColorFor(roles.tokenColors, scope);
        expect(`#${ruleFor(editor, token)?.foreground}`, token).toBe(
          rule?.foreground,
        );
      }
    }
  });

  it("hands Monaco the workbench colours by their VS Code ids", () => {
    for (const theme of builtinThemes()) {
      const { colors } = editorRoles(theme);
      const monaco = editorTheme(theme).monaco.colors;
      for (const id of [
        "editor.background",
        "editor.foreground",
        "editor.selectionBackground",
        "editor.lineHighlightBackground",
        "editorLineNumber.foreground",
        "editorLineNumber.activeForeground",
        "editor.findMatchHighlightBackground",
        "editorCursor.foreground",
        "editorBracketMatch.background",
        "editorError.foreground",
        "editorWarning.foreground",
        "editorInfo.foreground",
        "editorHint.foreground",
      ] as const) {
        expect(monaco[id], id).toBe(colors[id]);
      }
      // Focus is the status line's, never a ring.
      expect(monaco["focusBorder"]).toBe("#00000000");
    }
  });

  it("picks the longest scope prefix, as VS Code does", () => {
    const rules = [
      { scope: ["constant"], foreground: "#111111" },
      { scope: ["constant.numeric"], foreground: "#222222" },
    ];
    expect(tokenColorFor(rules, "constant.numeric.integer")?.foreground).toBe(
      "#222222",
    );
    expect(tokenColorFor(rules, "constant.language")?.foreground).toBe(
      "#111111",
    );
    expect(tokenColorFor(rules, "constants")).toBeUndefined();
  });

  it("is a dark base on a dark ground and a light one on a light ground", () => {
    for (const theme of builtinThemes()) {
      expect(editorTheme(theme).monaco.base).toBe(
        isDark(theme.background) ? "vs-dark" : "vs",
      );
    }
  });

  it("draws the carets behind text that still reads on them", () => {
    for (const theme of builtinThemes()) {
      const { colors } = editorRoles(theme);
      const fg = colors["editor.foreground"];
      const caret = editorTheme(theme).properties["--devhub-editor-caret"];
      expect(caret).toMatch(/^#[0-9a-f]{6}$/u);
      expect(contrast(fg, caret)).toBeGreaterThan(
        Math.min(2.9, contrast(fg, colors["editor.background"]) * 0.9),
      );
    }
  });

  it("gives Monaco its rule colours without a #, and its UI colours with one", () => {
    const theme = editorTheme(builtinThemes()[0]);
    for (const rule of theme.monaco.rules) {
      expect(rule.foreground).toMatch(/^[0-9a-f]{6}$/u);
    }
    for (const color of Object.values(theme.monaco.colors)) {
      expect(color).toMatch(/^#[0-9a-f]{6,8}$/u);
    }
  });
});
