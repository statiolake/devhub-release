/**
 * What DevHub tells the programs in its terminals about the colour theme it
 * wears (`docs/window-and-pages.md`, "Terminal programs"): the value and its
 * spellings. `main/shell/themePublication.ts` delivers it.
 */

import { join } from "node:path";
import type { ProfileLocations } from "./profile.js";
import { ANSI_COLOURS, hexOf, over, parseCssColor } from "./themes/color.js";
import { type ThemeKind, themeKindOf, type Theme } from "./themes/theme.js";
import { jsonFileText } from "./jsonFileText.js";

export type PublishedThemeColors = Omit<Theme, "name" | "palette"> & {
  readonly ansi: Theme["palette"];
};

export interface PublishedTheme {
  /** A reader may refuse one it does not know. */
  readonly version: 2;
  readonly name: string;
  readonly kind: ThemeKind;
  readonly background: ThemeKind;
  /** Worn for this session only (Theme: Preview…). */
  readonly temporary: boolean;
  readonly colors: PublishedThemeColors;
  readonly fzf: string;
}

export function themeOfPublished(published: PublishedTheme): Theme {
  const { ansi, ...colors } = published.colors;
  return { name: published.name, ...colors, palette: ansi };
}

export const THEME_ENV = {
  name: "DEVHUB_THEME",
  kind: "DEVHUB_THEME_KIND",
  background: "DEVHUB_THEME_BACKGROUND",
  colors: "DEVHUB_THEME_COLORS",
  fzf: "DEVHUB_FZF_COLORS",
  file: "DEVHUB_THEME_FILE",
} as const;

const BLACK = { r: 0, g: 0, b: 0 };

/**
 * A CSS colour as `#rrggbb`, a translucent one painted on `ground`, which is
 * itself opaque. Undefined for what is no colour.
 */
export function opaqueHex(value: string, ground?: string): string | undefined {
  const color = parseCssColor(value);
  if (color === undefined) return undefined;
  const under = ground === undefined ? undefined : parseCssColor(ground);
  return hexOf(over(color, under ?? BLACK));
}

function publishedColorsOf(theme: Theme): PublishedThemeColors {
  const background = opaqueHex(theme.background) ?? "#000000";
  const foreground = opaqueHex(theme.foreground, background) ?? "#cccccc";
  const selectionForeground =
    theme.selectionForeground === undefined
      ? undefined
      : opaqueHex(theme.selectionForeground, background);
  return {
    background,
    foreground,
    cursor: opaqueHex(theme.cursor, background) ?? foreground,
    cursorText: opaqueHex(theme.cursorText, background) ?? background,
    selectionBackground:
      opaqueHex(theme.selectionBackground, background) ?? foreground,
    ...(selectionForeground === undefined ? {} : { selectionForeground }),
    ansi: Array.from(
      { length: ANSI_COLOURS },
      (_, index) =>
        opaqueHex(theme.palette[index] ?? "", background) ?? foreground,
    ),
  };
}

/**
 * The accents are the ANSI colours a hand-made fzf scheme usually takes them
 * from.
 */
export function fzfColorsOf(colors: PublishedThemeColors): string {
  const ansi = (index: number): string =>
    colors.ansi[index] ?? colors.foreground;
  return [
    `fg:${colors.foreground}`,
    `bg:${colors.background}`,
    `hl:${ansi(4)}`,
    `fg+:${colors.selectionForeground ?? colors.foreground}`,
    `bg+:${colors.selectionBackground}`,
    `hl+:${ansi(12)}`,
    `info:${ansi(3)}`,
    `prompt:${ansi(4)}`,
    `pointer:${ansi(5)}`,
    `marker:${ansi(2)}`,
    `spinner:${ansi(5)}`,
    `header:${ansi(6)}`,
    `border:${ansi(8)}`,
    `gutter:${colors.background}`,
    `query:${colors.foreground}`,
  ].join(",");
}

/** A shell splits it with nothing but its own word splitting. */
export function themeColorsString(colors: PublishedThemeColors): string {
  return [
    `bg=${colors.background}`,
    `fg=${colors.foreground}`,
    `cursor=${colors.cursor}`,
    `cursor_text=${colors.cursorText}`,
    `selection=${colors.selectionBackground}`,
    ...(colors.selectionForeground === undefined
      ? []
      : [`selection_fg=${colors.selectionForeground}`]),
    ...colors.ansi.map((color, index) => `color${String(index)}=${color}`),
  ].join(" ");
}

export function publishedThemeOf(
  theme: Theme,
  temporary: boolean,
): PublishedTheme {
  const colors = publishedColorsOf(theme);
  const kind = themeKindOf(theme);
  return {
    version: 2,
    name: theme.name,
    kind,
    background: kind,
    temporary,
    colors,
    fzf: fzfColorsOf(colors),
  };
}

/** `themeFile` only where the file is on the machine the pane runs on. */
export function themeEnvironment(
  theme: PublishedTheme,
  themeFile: string | undefined,
): Record<string, string> {
  return {
    [THEME_ENV.name]: theme.name,
    [THEME_ENV.kind]: theme.kind,
    [THEME_ENV.background]: theme.background,
    [THEME_ENV.colors]: themeColorsString(theme.colors),
    [THEME_ENV.fzf]: theme.fzf,
    ...(themeFile === undefined ? {} : { [THEME_ENV.file]: themeFile }),
  };
}

export function themeFileText(theme: PublishedTheme): string {
  return jsonFileText(theme);
}

export function themeFilePath(
  profile: Pick<ProfileLocations, "stateDirectory">,
): string {
  return join(profile.stateDirectory, "theme.json");
}
