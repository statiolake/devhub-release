/**
 * DevHub's colour themes (`docs/themes.md`): a terminal palette each, the way
 * Ghostty's are, and everything DevHub paints is derived from the one the
 * settings select. The built-in ones are DevHub's own two (`devhubThemes.ts`)
 * and the permissively licensed part of iTerm2-Color-Schemes, the collection
 * Ghostty ships (`builtinThemes.generated.ts`).
 */

import type { CustomThemeConfig } from "../configTables/themes.js";
import type { ShellPalette } from "../palette.js";
import { BUILTIN_THEME_ROWS } from "./builtinThemes.generated.js";
import {
  clearer,
  isDark,
  mix,
  normalizeHex,
  oklchOf,
  shiftLightness,
  withContrast,
  TEXT_CONTRAST,
} from "./color.js";
import { DEVHUB_THEMES } from "./devhubThemes.js";
import { codeColors } from "./codeRoles.js";
import { extensionRoles } from "./extensionRoles.js";
import { meaningColoursOf } from "./meaningColours.js";

export {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME_SELECTION,
  formatThemeSelection,
  parseThemeSelection,
  type ThemeSelection,
} from "./selection.js";

/** One theme: every colour `#rrggbb`. */
export interface Theme {
  readonly name: string;
  readonly background: string;
  readonly foreground: string;
  readonly cursor: string;
  readonly cursorText: string;
  readonly selectionBackground: string;
  /** Absent: a selected cell keeps its own colour. */
  readonly selectionForeground?: string;
  /** ANSI 0–15: black, red, green, yellow, blue, magenta, cyan, white, then bright. */
  readonly palette: readonly string[];
}

export type ThemeOrigin = "devhub" | "builtin" | "custom";

export interface CatalogTheme extends Theme {
  readonly origin: ThemeOrigin;
}

/** By the theme's background. */
export type ThemeKind = "dark" | "light";

export interface AvailableTheme extends Pick<CatalogTheme, "name" | "origin"> {
  readonly kind: ThemeKind;
}

export function themeKindOf(theme: Theme): ThemeKind {
  return isDark(theme.background) ? "dark" : "light";
}

let builtins: readonly CatalogTheme[] | undefined;

function rowTheme(name: string, colors: string): CatalogTheme {
  const values = colors.split(" ").map((value) => `#${value}`);
  const [background, foreground, cursor, cursorText, selection, selectionFg] =
    values;
  return {
    name,
    origin: "builtin",
    background: background ?? "#000000",
    foreground: foreground ?? "#ffffff",
    cursor: cursor ?? foreground ?? "#ffffff",
    cursorText: cursorText ?? background ?? "#000000",
    selectionBackground: selection ?? "#808080",
    ...(selectionFg === undefined ? {} : { selectionForeground: selectionFg }),
    palette: values.slice(6, 22),
  };
}

/** Every built-in theme: DevHub's two first, then the collection by name. */
export function builtinThemes(): readonly CatalogTheme[] {
  builtins ??= [
    ...DEVHUB_THEMES.map((theme) => ({ ...theme, origin: "devhub" as const })),
    ...BUILTIN_THEME_ROWS.map(([name, colors]) => rowTheme(name, colors)),
  ];
  return builtins;
}

export class ThemeCatalog {
  private readonly byName = new Map<string, CatalogTheme>();
  private readonly byFold = new Map<string, CatalogTheme>();

  constructor(custom: readonly Theme[] = []) {
    for (const theme of builtinThemes()) this.add(theme);
    // After the built-in ones: a custom theme of the same name wins.
    for (const theme of custom) this.add({ ...theme, origin: "custom" });
  }

  private add(theme: CatalogTheme): void {
    this.byName.set(theme.name, theme);
    this.byFold.set(theme.name.toLowerCase(), theme);
  }

  /** The theme called `name`: exactly, else ignoring case. */
  find(name: string): CatalogTheme | undefined {
    return this.byName.get(name) ?? this.byFold.get(name.trim().toLowerCase());
  }

  /** Every theme, custom ones first, then DevHub's, then the collection. */
  list(): readonly CatalogTheme[] {
    const all = [...this.byName.values()];
    const rank = (theme: CatalogTheme): number =>
      theme.origin === "custom" ? 0 : theme.origin === "devhub" ? 1 : 2;
    return all.sort((a, b) => rank(a) - rank(b));
  }
}

/**
 * A custom theme's colours, with the optional ones filled in the way a terminal
 * would (`docs/themes.md`, "Your own").
 */
export function completeTheme(fields: CustomThemeConfig): Theme {
  const background = normalizeHex(fields.background);
  const foreground = normalizeHex(fields.foreground);
  const selectionForeground =
    fields.selection_foreground === undefined
      ? undefined
      : normalizeHex(fields.selection_foreground);
  return {
    name: fields.name,
    background,
    foreground,
    cursor:
      fields.cursor === undefined ? foreground : normalizeHex(fields.cursor),
    cursorText:
      fields.cursor_text === undefined
        ? background
        : normalizeHex(fields.cursor_text),
    selectionBackground:
      fields.selection_background === undefined
        ? mix(background, foreground, 0.25)
        : normalizeHex(fields.selection_background),
    ...(selectionForeground === undefined ? {} : { selectionForeground }),
    palette: fields.palette.map(normalizeHex),
  };
}

/**
 * The palette of DevHub's window and every page (`docs/themes.md`, "What is
 * derived from it").
 */
export function shellPaletteOfTheme(theme: Theme): ShellPalette {
  const base = themeKindOf(theme);
  const ground = theme.background;
  const groundL = oklchOf(ground).l;
  // Near black, a step of 0.04 rounds back to the ground itself: lift it
  // to where a step shows.
  const chrome =
    groundL < 0.16
      ? shiftLightness(ground, Math.max(0.04, 0.16 - groundL))
      : shiftLightness(ground, -0.04);
  const blue = theme.palette[4] ?? theme.foreground;
  const brightBlue = theme.palette[12] ?? blue;
  const picked = clearer(blue, brightBlue, ground);
  const accent = withContrast(picked, ground, TEXT_CONTRAST);
  const accentInk = clearer(ground, theme.foreground, accent);
  // The Editor's own severity roles, read as ink on the ground: the same red in
  // a squiggle, a notice and a failed tool. 5.1:1 on the ground, so it still
  // reads at `TEXT_CONTRAST` on its own faint wash (an inline diagnostic's, a
  // badge's): 5:1 left a light theme's warning at 4.49 there.
  const roles = extensionRoles(theme);
  const severity = (color: string) => withContrast(color, ground, 5.1);
  return {
    base,
    surface: ground,
    chrome,
    ink: theme.foreground,
    accent,
    accentInk,
    error: severity(roles.error),
    warning: severity(roles.warning),
    info: severity(roles.info),
    hint: severity(roles.hint),
    ...meaningColoursOf(theme),
    code: codeColors(theme),
  };
}
