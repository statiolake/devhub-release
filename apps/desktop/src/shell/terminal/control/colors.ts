/**
 * The theme's palette (`../theme.ts`) as the terminal's painter and its
 * engine take it: 24-bit colours, the 256 of the palette among them.
 */

import { fadedInto, rgbOfCss } from "../../grid/painter";
import type { TerminalPaletteWire } from "../../../ipc/appShell";

/** xterm's 256 colours past the theme's 16: the cube and the greys. */
function palette256(ansi: readonly number[]): number[] {
  const out = [...ansi];
  const steps = [0, 95, 135, 175, 215, 255];
  for (let i = 0; i < 216; i++) {
    out.push(
      (steps[Math.floor(i / 36)] << 16) |
        (steps[Math.floor(i / 6) % 6] << 8) |
        steps[i % 6],
    );
  }
  for (let i = 0; i < 24; i++) {
    const g = 8 + i * 10;
    out.push((g << 16) | (g << 8) | g);
  }
  return out;
}

export type TerminalColors = ReturnType<typeof colorsOf>;

export function colorsOf(palette: TerminalPaletteWire | undefined) {
  const foreground = rgbOfCss(palette?.foreground ?? "") ?? 0xd0d0d0;
  const background = rgbOfCss(palette?.background ?? "") ?? 0x1e1e1e;
  const ansi = (palette?.palette ?? []).map((c) => rgbOfCss(c) ?? 0);
  // What the find bar found, in the theme's yellow (ANSI 3).
  const found = ansi[3] ?? 0xe5c07b;
  return {
    foreground,
    background,
    found: fadedInto(found, background, 65),
    current: found,
    currentText: background,
    selection:
      rgbOfCss(palette?.selectionBackground ?? "") ??
      fadedInto(foreground, background, 25),
    // The block cursor is the theme's `cursor`, the character in it its
    // `cursor_text` (as Ghostty draws them).
    cursor: rgbOfCss(palette?.cursor ?? "") ?? foreground,
    cursorText: rgbOfCss(palette?.cursorText ?? "") ?? background,
    palette: ansi.length === 16 ? palette256(ansi) : undefined,
  };
}
