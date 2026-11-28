/**
 * The font of DevHub's cell grids, the terminal panes: `[appearance]
 * terminal_font_family`, `terminal_font_size` and `terminal_line_height`,
 * drawn bolder with `terminal_font_thicken`.
 */

import { terminalFontStack } from "../terminal/theme";
import type { FontSpec } from "./painter";

/** What the appearance says about the terminal font. */
export interface TerminalFontSettings {
  readonly terminalFontFamily?: string | undefined;
  readonly terminalFontSize?: number | undefined;
  readonly terminalLineHeight?: number | undefined;
  readonly terminalFontThicken?: boolean | undefined;
}

/** `model/config.ts`' defaults, for a page that has no appearance yet. */
const DEFAULT_SIZE = 13;
const DEFAULT_LINE_HEIGHT = 1;

/** The terminal panes' font, from the appearance. */
export function terminalCellFont(
  appearance: TerminalFontSettings | undefined,
): FontSpec {
  return {
    family: terminalFontStack(appearance?.terminalFontFamily),
    size: appearance?.terminalFontSize ?? DEFAULT_SIZE,
    lineHeight: appearance?.terminalLineHeight ?? DEFAULT_LINE_HEIGHT,
    ...(appearance?.terminalFontThicken === true ? { thicken: true } : {}),
  };
}
