/**
 * What DevHub tells the programs in its terminals about the colour theme it
 * wears.
 *
 * It *publishes* the theme — its name, its kind, and the sixteen ANSI colours
 * with the background, foreground, cursor and selection its own terminals
 * were given — for a person's config to use (fzf, a shell prompt, an
 * editor). Two channels carry the same value
 * (`main/shell/themePublication.ts` sends it):
 *
 * - **the environment** of every new pane (`themeEnvironment`), stated in each
 *   DevHub tmux server's global environment;
 * - **a file** (`themeFileText`, at `themeFilePath`), rewritten atomically on
 *   every change, for programs already running to watch.
 *
 * This module is the value and its spellings, with nothing to do with how they
 * are delivered. The documented interface is `docs/window-and-pages.md`,
 * "Terminal programs".
 */

import { ANSI_COLOURS } from "./themes/color.js";
import { join } from "node:path";
import type { ProfileLocations } from "./profile.js";
import { hexOf, over, parseCssColor } from "./themes/color.js";
import { themeKindOf, type Theme, type ThemeKind } from "./themes/theme.js";

/** `dark` or `light`, by the theme's background. */
export type PublishedThemeKind = ThemeKind;

/**
 * The theme's colours, each as `#rrggbb`, made opaque over the background; its
 * `palette` is called `ansi` in the file.
 */
export type PublishedThemeColors = Omit<Theme, "name" | "palette"> & {
  readonly ansi: Theme["palette"];
};

/** The value itself, as `theme.json` holds it. */
export interface PublishedTheme {
  /** The format of this object; a reader may refuse one it does not know. */
  readonly version: 2;
  /** What `[appearance] theme` names it by. */
  readonly name: string;
  readonly kind: PublishedThemeKind;
  /** What `background` a program that only knows two should take. */
  readonly background: ThemeKind;
  /** True while a theme is only being worn for this session (Theme: Preview…). */
  readonly temporary: boolean;
  readonly colors: PublishedThemeColors;
  /** A ready `fzf --color=` value. */
  readonly fzf: string;
}

/** The theme a published one is of, its colours as they were published. */
export function themeOfPublished(published: PublishedTheme): Theme {
  const { ansi, ...colors } = published.colors;
  return { name: published.name, ...colors, palette: ansi };
}

/** The variable names, in one place: they are the interface. */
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
 * A CSS colour as `#rrggbb`, a translucent one painted on `ground` (which
 * is itself opaque). `undefined` for a value that is not a colour.
 */
export function opaqueHex(value: string, ground?: string): string | undefined {
  const color = parseCssColor(value);
  if (color === undefined) return undefined;
  const under = ground === undefined ? undefined : parseCssColor(ground);
  return hexOf(over(color, under ?? BLACK));
}

/** The theme's colours, every one made `#rrggbb`. */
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
 * `fzf --color=` from the terminal palette: the ground and ink are the
 * terminal's own, the current line is the selection, and the accents are the
 * ANSI colours a hand-made fzf scheme usually takes them from.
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

/**
 * `DEVHUB_THEME_COLORS`: `key=#rrggbb` pairs separated by spaces — `bg fg
 * cursor cursor_text selection [selection_fg] color0 … color15` — which a
 * shell splits with nothing but its own word splitting.
 */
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

/**
 * The variables a new pane is given. `themeFile` only where the file is on the
 * machine the pane runs on — this Mac's; a host's panes are told the rest.
 */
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

/** `theme.json`'s text: stable key order, one trailing newline. */
export function themeFileText(theme: PublishedTheme): string {
  return `${JSON.stringify(theme, null, 2)}\n`;
}

/**
 * `$XDG_STATE_HOME/devhub/theme.json` (`~/.local/state/devhub/theme.json`
 * when it is unset) — a path a config outside DevHub can name without asking
 * DevHub where it is. A profile other than the default writes its own,
 * `devhub-<profile>/`, as it has its own config directory.
 */
export function themeFilePath(
  profile: Pick<ProfileLocations, "stateDirectory">,
): string {
  return join(profile.stateDirectory, "theme.json");
}
