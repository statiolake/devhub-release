import { describe, expect, it } from "vitest";
import { CODE_COLORS, isPaletteColor } from "../palette.js";
import { codeColors } from "./codeRoles.js";
import { editorRoles } from "./editorRoles.js";
import { builtinThemes } from "./theme.js";

describe("the Editor's colours for code drawn outside it", () => {
  it("are each given by every built-in theme, as a colour a sheet can hold", () => {
    for (const theme of builtinThemes()) {
      const colors = codeColors(theme);
      expect(Object.keys(colors).sort(), theme.name).toEqual(
        [...CODE_COLORS].sort(),
      );
      for (const name of CODE_COLORS)
        expect(isPaletteColor(colors[name]), `${theme.name} ${name}`).toBe(
          true,
        );
    }
  });

  it("are the Editor's own", () => {
    for (const theme of builtinThemes()) {
      const { colors, tokenColors } = editorRoles(theme);
      const code = codeColors(theme);
      expect(code["added-line"]).toBe(
        colors["diffEditor.insertedLineBackground"],
      );
      expect(code.string).toBe(
        tokenColors.find((rule) => rule.scope.includes("string"))?.foreground,
      );
    }
  });
});
