import { describe, expect, it } from "vitest";
import { contrast, distance, oklchOf } from "./color.js";
import { editorRoles, type EditorRoles } from "./editorRoles.js";
import { tokenColorFor } from "./monacoTheme.js";
import { builtinThemes, completeTheme, ThemeCatalog } from "./theme.js";

/** The scopes whose colour is text: each reads on the ground. */
const TEXT_SCOPES = [
  "keyword",
  "entity.name.function",
  "entity.name.type",
  "string",
  "constant.numeric",
  "constant.character.escape",
  "entity.other.attribute-name",
  "variable.language",
] as const;

function builtin(name: string) {
  const theme = new ThemeCatalog().find(name);
  if (!theme) throw new Error(`no ${name}`);
  return theme;
}

const scope = (roles: EditorRoles, name: string): string => {
  const rule = tokenColorFor(roles.tokenColors, name);
  if (rule === undefined) throw new Error(`no rule for ${name}`);
  return rule.foreground;
};

describe("the Editor's colours", () => {
  it("read on the background in every built-in theme", () => {
    for (const theme of builtinThemes()) {
      const roles = editorRoles(theme);
      const bg = roles.colors["editor.background"];
      const fg = roles.colors["editor.foreground"];
      for (const name of TEXT_SCOPES) {
        // 4.5:1, or as close as the gamut lets a colour of that hue come.
        expect(contrast(scope(roles, name), bg), name).toBeGreaterThan(4.3);
      }
      expect(contrast(scope(roles, "comment"), bg)).toBeGreaterThan(2.9);
      // A theme whose own text is below 3:1 (Matrix) cannot do better.
      expect(
        contrast(fg, roles.colors["editor.selectionBackground"]),
      ).toBeGreaterThan(Math.min(3, contrast(fg, bg) * 0.85));
    }
  });

  it("are the theme's own ground, text and cursor", () => {
    for (const theme of builtinThemes()) {
      const { colors } = editorRoles(theme);
      expect(colors["editor.background"]).toBe(theme.background);
      expect(colors["editor.foreground"]).toBe(theme.foreground);
      expect(colors["editorCursor.foreground"]).toBe(theme.cursor);
      expect(colors["editorCursor.background"]).toBe(theme.cursorText);
    }
  });

  it("take the theme's own hues where they read, as VS Code's well-known themes assign them", () => {
    const theme = builtin("Catppuccin Mocha");
    const roles = editorRoles(theme);
    const palette = theme.palette;
    expect(scope(roles, "keyword.control")).toBe(palette[5]);
    expect(scope(roles, "entity.name.function")).toBe(palette[4]);
    expect(scope(roles, "entity.name.type")).toBe(palette[3]);
    expect(scope(roles, "string.quoted.double")).toBe(palette[2]);
    expect(scope(roles, "constant.character.escape")).toBe(palette[6]);
    // Numbers are orange, made between red and yellow.
    const hue = oklchOf(scope(roles, "constant.numeric")).h;
    expect(hue).toBeGreaterThan(oklchOf(palette[1] ?? "").h);
    expect(hue).toBeLessThan(oklchOf(palette[3] ?? "").h);
  });

  it("give a hue slot with no hue, or a copy of another, a hue of its own", () => {
    const grey = "#888888";
    const theme = completeTheme({
      name: "Broken",
      background: "#101010",
      foreground: "#e0e0e0",
      palette: [
        "#000000",
        "#e06c75",
        "#98c379",
        "#e5c07b",
        "#61afef",
        grey, // magenta is grey
        "#61afef", // cyan is blue
        "#e0e0e0",
        "#5c6370",
        "#e06c75",
        "#98c379",
        "#e5c07b",
        "#61afef",
        grey,
        "#61afef",
        "#ffffff",
      ],
    });
    const roles = editorRoles(theme);
    expect(oklchOf(scope(roles, "keyword")).c).toBeGreaterThan(0.05);
    expect(
      distance(
        scope(roles, "string.regexp"),
        scope(roles, "entity.name.function"),
      ),
    ).toBeGreaterThan(0.04);
  });

  it("leave a grey theme grey, and tell keywords by weight", () => {
    const theme = completeTheme({
      name: "Grey",
      background: "#111111",
      foreground: "#dddddd",
      palette: Array.from({ length: 16 }, (_, i) =>
        i % 2 === 0 ? "#999999" : "#bbbbbb",
      ),
    });
    const keyword = tokenColorFor(editorRoles(theme).tokenColors, "keyword");
    expect(keyword).toMatchObject({ foreground: "#dddddd", fontStyle: "bold" });
  });

  it("separate the current line, the status bar and the bracket match from the ground, quietest first", () => {
    for (const theme of builtinThemes()) {
      const { colors } = editorRoles(theme);
      const bg = colors["editor.background"];
      const line = distance(bg, colors["editor.lineHighlightBackground"]);
      const status = distance(bg, colors["statusBar.background"]);
      const bracket = distance(bg, colors["editorBracketMatch.background"]);
      expect(line).toBeLessThan(status);
      expect(status).toBeLessThan(bracket);
    }
  });

  it("are a light theme's for a light theme", () => {
    const { colors } = editorRoles(builtin("Catppuccin Latte"));
    expect(colors["editor.background"]).toBe("#eff1f5");
    expect(colors["editor.foreground"]).toBe("#4c4f69");
  });
});
