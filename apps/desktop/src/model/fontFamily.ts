/**
 * The one rule for a terminal font family.
 *
 * Three places have an opinion about this value — the config loader that reads
 * `settings.toml`, the appearance projection the shell renders from, and the
 * field in the Settings window someone types into. When each states the rule in
 * its own words they drift, and the first symptom is a value one of them
 * accepts and another refuses, with a message that names neither.
 *
 * The rule itself is short, because a font family is a CSS `font-family` value
 * and CSS is what decides whether it resolves: a bare name (`Menlo`), a name
 * with spaces (`SF Mono`), a quoted name (`"Fira Code"`), or a fallback list
 * (`JetBrains Mono, Menlo, monospace`) are all ordinary. DevHub is not the
 * judge of whether a font is installed — an unresolvable name simply falls back
 * the way CSS falls back — so it refuses only the two things that are not a
 * font family at all: nothing, and text carrying control characters, which no
 * font name contains and which would be re-read as something else on the way
 * through TOML.
 */

import { textLength } from "./textLimits.js";
import { hasControlCharacter } from "./controlCharacters.js";

/**
 * As many characters as DevHub will carry.
 *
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
 * The rule, in the words shown to whoever broke it.
 *
 * It is a sentence rather than a code because the only reason to show it is
 * that someone typed a value and needs to know what would be accepted instead.
 */
export const FONT_FAMILY_RULE = `フォントは CSS の font-family の値で書きます: 名前（Menlo、SF Mono、"Fira Code"）か、それをカンマで区切ったもの。空にはできず、制御文字は使えず、${String(MAX_FONT_FAMILY_LENGTH)} 文字までです。`;

/** DevHub's monospace font as the settings have it (`[appearance] terminal_font_*`): what the terminals, the Editor and code everywhere are drawn in. */
export interface MonospaceFont {
  readonly family: string;
  readonly size: number;
  /** The row as a multiple of the font's line box (`terminal_line_height`). */
  readonly lineHeight: number;
}

/** The terminal panes' font as every window has it. */
export interface TerminalFont {
  readonly terminalFontFamily: string;
  /** `[appearance] terminal_font_size`, unzoomed: the zoom is `terminalZoom`. */
  readonly terminalFontSize: number;
  readonly terminalLineHeight: number;
}

/** The monospace font every page wears: the terminal panes' own. */
export const monospaceFontOf = (appearance: TerminalFont): MonospaceFont => ({
  family: appearance.terminalFontFamily,
  size: appearance.terminalFontSize,
  lineHeight: appearance.terminalLineHeight,
});
