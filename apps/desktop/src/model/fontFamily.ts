/**
 * The one rule for a terminal font family, for the loader that reads
 * `settings.toml`, the appearance the shell renders from and the Settings
 * window's field: each with a rule of its own would drift, one accepting what
 * another refuses.
 *
 * A font family is a CSS `font-family` value, and CSS decides whether it
 * resolves. DevHub is not the judge of whether a font is installed — an
 * unresolvable name falls back the way CSS falls back — so it refuses only what
 * is no font family at all: nothing, and text carrying control characters,
 * which no font name contains and which would be re-read as something else on
 * the way through TOML.
 */

import { textLength } from "./textLimits.js";
import { hasControlCharacter } from "./controlCharacters.js";

/**
 * A fallback list of any reasonable length fits well inside this; the bound is
 * here so a pasted document cannot become the value that every appearance
 * projection from then on has to carry.
 */
export const MAX_FONT_FAMILY_LENGTH = 128;

export function isValidFontFamily(value: string): boolean {
  return (
    value.trim().length > 0 &&
    textLength(value) <= MAX_FONT_FAMILY_LENGTH &&
    !hasControlCharacter(value)
  );
}

/**
 * In the words shown to whoever broke it: a sentence rather than a code,
 * because someone typed a value and needs to know what would be accepted
 * instead.
 */
export const FONT_FAMILY_RULE = `フォントは CSS の font-family の値で書きます: 名前（Menlo、SF Mono、"Fira Code"）か、それをカンマで区切ったもの。空にはできず、制御文字は使えず、${String(MAX_FONT_FAMILY_LENGTH)} 文字までです。`;

/**
 * DevHub's, as the settings have it (`[appearance] terminal_font_*`): what the
 * terminals, the Editor and code everywhere are drawn in.
 */
export interface MonospaceFont {
  readonly family: string;
  readonly size: number;
  /** The row as a multiple of the font's line box. */
  readonly lineHeight: number;
}

/** The terminal panes' font, as every window has it. */
export interface TerminalFont {
  readonly terminalFontFamily: string;
  /** Unzoomed: the zoom is `terminalZoom`. */
  readonly terminalFontSize: number;
  readonly terminalLineHeight: number;
}

/** The font every page wears: the terminal panes' own. */
export const monospaceFontOf = (appearance: TerminalFont): MonospaceFont => ({
  family: appearance.terminalFontFamily,
  size: appearance.terminalFontSize,
  lineHeight: appearance.terminalLineHeight,
});
