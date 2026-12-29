/**
 * `[appearance] theme`: which theme each appearance wears. On its own, apart
 * from the catalog, so the Settings page can check what is typed without
 * carrying every built-in theme's colours.
 */

/** The theme a selection falls back to for a name nobody has. */
export const DEFAULT_DARK_THEME = "DevHub Dark";
export const DEFAULT_LIGHT_THEME = "DevHub Light";

/** Which theme each appearance wears. */
export interface ThemeSelection {
  readonly light: string;
  readonly dark: string;
}

/** Which theme each appearance wears when the file does not say. */
export const DEFAULT_THEMES: ThemeSelection = {
  light: DEFAULT_LIGHT_THEME,
  dark: DEFAULT_DARK_THEME,
};
/** `[appearance] theme` when the file does not say. */
export const DEFAULT_THEME_SELECTION = formatThemeSelection(DEFAULT_THEMES);

/**
 * `[appearance] theme`, read: `Name`, or `light:Name,dark:Name` in either
 * order (Ghostty's syntax). A sentence when it is neither.
 */
export function parseThemeSelection(
  text: string,
): ThemeSelection | { readonly problem: string } {
  const value = text.trim();
  if (value === "") return { problem: "テーマが指定されていません" };
  const pair = /^(light|dark)\s*:/iu.test(value);
  if (!pair) return { light: value, dark: value };
  const halves: Partial<Record<keyof ThemeSelection, string>> = {};
  for (const part of value.split(",")) {
    const match = /^\s*(light|dark)\s*:\s*(.*?)\s*$/iu.exec(part);
    if (!match?.[1]) {
      return {
        problem: `'${part.trim()}' は light:<name> でも dark:<name> でもありません`,
      };
    }
    const half = match[1].toLowerCase() as keyof ThemeSelection;
    if (halves[half] !== undefined) {
      return { problem: `${half} のテーマが 2 回指定されています` };
    }
    if (!match[2]) return { problem: `${half} のテーマに名前がありません` };
    halves[half] = match[2];
  }
  if (halves.light === undefined || halves.dark === undefined) {
    return {
      problem: `${THEME_PAIR_FORM} には両方が必要です`,
    };
  }
  return { light: halves.light, dark: halves.dark };
}

/** The selection as `[appearance] theme` writes it. */
export function formatThemeSelection(selection: ThemeSelection): string {
  return selection.light === selection.dark
    ? selection.light
    : pairOf(selection.light, selection.dark);
}

function pairOf(light: string, dark: string): string {
  return `light:${light},dark:${dark}`;
}

/** A selection of two themes, as it is spelled. */
export const THEME_PAIR_FORM = pairOf("<name>", "<name>");
