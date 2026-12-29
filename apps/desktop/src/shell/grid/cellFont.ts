/**
 * The font of DevHub's cell grids, the terminal panes: `[appearance]
 * terminal_font_family`, `terminal_font_size` and `terminal_line_height`,
 * drawn bolder with `terminal_font_thicken`.
 */

import type { AppAppearanceWire } from "../../ipc/appShell";
import { APPEARANCE } from "../../model/configTables/appearance";
import { terminalFontStack } from "../terminal/theme";
import type { FontSpec } from "./painter";

/** What the appearance says about the terminal font. */
export type TerminalFontSettings = Partial<
  Pick<
    AppAppearanceWire,
    | "terminalFontFamily"
    | "terminalFontSize"
    | "terminalLineHeight"
    | "terminalFontThicken"
  >
>;

/** The settings' own defaults, for a page that has no appearance yet. */
const { terminal_font_size: SIZE, terminal_line_height: LINE_HEIGHT } =
  APPEARANCE.keys;

/** The terminal panes' font, from the appearance. */
export function terminalCellFont(
  appearance: TerminalFontSettings | undefined,
): FontSpec {
  return {
    family: terminalFontStack(appearance?.terminalFontFamily),
    size: appearance?.terminalFontSize ?? SIZE.default,
    lineHeight: appearance?.terminalLineHeight ?? LINE_HEIGHT.default,
    ...(appearance?.terminalFontThicken === true ? { thicken: true } : {}),
  };
}
