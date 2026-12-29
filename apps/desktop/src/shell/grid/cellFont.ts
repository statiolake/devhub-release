/**
 * The font of DevHub's cell grids, the terminal panes: `[appearance]
 * terminal_font_family`, `terminal_font_size` and `terminal_line_height`,
 * drawn bolder with `terminal_font_thicken`.
 */

import { APPEARANCE } from "../../model/configTables/appearance";
import {
  monospaceFontOf,
  type MonospaceFont,
  type TerminalFont,
} from "../../model/fontFamily";
import { terminalFontStack } from "../terminal/theme";
import type { Size } from "../../model/geometry";
import { measureFont, type FontSpec } from "./painter";

/** The settings' own defaults, for a page that has no appearance yet. */
const { terminal_font_size: SIZE, terminal_line_height: LINE_HEIGHT } =
  APPEARANCE.keys;

/** The terminal panes' font as `appearance` has it: the settings' defaults until there is one. */
export function cellFontOf(
  appearance:
    | (TerminalFont & { readonly terminalFontThicken: boolean })
    | undefined,
): FontSpec {
  return terminalCellFont(
    appearance && monospaceFontOf(appearance),
    appearance?.terminalFontThicken,
  );
}

/** A terminal pane's cell in `font`, in the window's pixels at the panes' `zoom`. */
export function terminalCell(
  font: MonospaceFont | undefined,
  zoom: number,
): Size {
  const { width, height } = measureFont(terminalCellFont(font));
  return { width: width * zoom, height: height * zoom };
}

/** The terminal panes' font, from the appearance's (`monospaceFontOf`). */
export function terminalCellFont(
  font: MonospaceFont | undefined,
  thicken = false,
): FontSpec {
  return {
    family: terminalFontStack(font?.family),
    size: font?.size ?? SIZE.default,
    lineHeight: font?.lineHeight ?? LINE_HEIGHT.default,
    ...(thicken ? { thicken } : {}),
  };
}
