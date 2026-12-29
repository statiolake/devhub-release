/**
 * The theme's palette (`../theme.ts`) as the terminal's painter and its
 * engine take it: 24-bit colours, the 256 of the palette among them.
 */

import { ANSI_COLOURS } from "../../../model/themes/color";
import { fadedInto, rgbOfCss, rgbNumber } from "../../grid/painter";
import type { TerminalPaletteWire } from "../../../ipc/appShell";
import { codeColors } from "../../../model/themes/codeRoles";

/** xterm's 256 colours past the theme's 16: the cube and the greys. */
function palette256(ansi: readonly number[]): number[] {
  const out = [...ansi];
  const steps = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) {
    out.push(
      rgbNumber(
        steps[Math.floor(i / 36)],
        steps[Math.floor(i / 6) % 6],
        steps[i % 6],
      ),
    );
  }
  for (let i = 0; i < 24; i++) {
    const g = 8 + i * 10;
    out.push(rgbNumber(g, g, g));
  }
  return out;
}

export type TerminalColors = ReturnType<typeof colorsOf>;

export function colorsOf(palette: TerminalPaletteWire | undefined) {
  const foreground = rgbOfCss(palette?.foreground ?? "") ?? 0xd0d0d0;
  const background = rgbOfCss(palette?.background ?? "") ?? 0x1e1e1e;
  const ansi = (palette?.palette ?? []).map((c) => rgbOfCss(c) ?? 0);
  // What the find bar found, in the theme's colours for a match, as on every
  // page (`find/find.css`, a plain mark without a theme there too).
  const code = palette === undefined ? undefined : codeColors(palette);
  return {
    foreground,
    background,
    found: rgbOfCss(code?.match ?? "") ?? fadedInto(foreground, background, 88),
    current: rgbOfCss(code?.["match-current"] ?? "") ?? foreground,
    currentText: background,
    selection:
      rgbOfCss(palette?.selectionBackground ?? "") ??
      fadedInto(foreground, background, 25),
    // The block cursor is the theme's `cursor`, the character in it its
    // `cursor_text` (as Ghostty draws them).
    cursor: rgbOfCss(palette?.cursor ?? "") ?? foreground,
    cursorText: rgbOfCss(palette?.cursorText ?? "") ?? background,
    palette: ansi.length === ANSI_COLOURS ? palette256(ansi) : undefined,
  };
}
