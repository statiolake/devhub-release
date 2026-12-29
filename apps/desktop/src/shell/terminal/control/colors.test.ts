import { describe, expect, it } from "vitest";
import { TERMINAL_PALETTE_FIELDS } from "../../../ipc/appShell";
import { sent } from "../../../model/sent";
import { codeColors } from "../../../model/themes/codeRoles";
import { builtinThemes } from "../../../model/themes/theme";
import { rgbOfCss } from "../../grid/painter";
import { colorsOf } from "./colors";

describe("what the find bar found in a terminal", () => {
  it("is in the colours every other page marks a match in, in every theme", () => {
    for (const theme of builtinThemes()) {
      const colors = colorsOf(sent(theme, TERMINAL_PALETTE_FIELDS));
      const code = codeColors(theme);
      expect(colors.found, theme.name).toBe(rgbOfCss(code.match));
      expect(colors.current, theme.name).toBe(rgbOfCss(code["match-current"]));
    }
  });
});
