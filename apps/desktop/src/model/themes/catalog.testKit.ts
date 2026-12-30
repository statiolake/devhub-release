import type { ShellPalette } from "../palette.js";
import { shellPaletteOfTheme, ThemeCatalog } from "./theme.js";

export function builtin(name: string) {
  const theme = new ThemeCatalog().find(name);
  if (!theme) throw new Error(`no ${name}`);
  return theme;
}

export const aPalette = (over: Partial<ShellPalette> = {}): ShellPalette => ({
  ...shellPaletteOfTheme(builtin("DevHub Dark")),
  ...over,
});
