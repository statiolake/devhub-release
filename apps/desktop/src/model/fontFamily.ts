/**
 * The one rule for a terminal font family.
 *
 * Three places have an opinion about this value — the config loader that reads
 * `config.toml`, the appearance projection the shell renders from, and the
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

/**
 * As many characters as DevHub will carry.
 *
 * A fallback list of any reasonable length fits well inside this; the bound is
 * here so a pasted document cannot become the value that every appearance
 * projection from then on has to carry.
 */
export const MAX_FONT_FAMILY_LENGTH = 128;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export function isValidFontFamily(value: string): boolean {
  return (
    value.trim().length > 0 &&
    [...value].length <= MAX_FONT_FAMILY_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

/**
 * The rule, in the words shown to whoever broke it.
 *
 * It is a sentence rather than a code because the only reason to show it is
 * that someone typed a value and needs to know what would be accepted instead.
 */
export const FONT_FAMILY_RULE = `フォントは CSS の font-family の値で書きます: 名前（Menlo、SF Mono、"Fira Code"）か、それをカンマで区切ったもの。空にはできず、制御文字は使えず、${String(MAX_FONT_FAMILY_LENGTH)} 文字までです。`;
