/**
 * Text helpers with no editor state: graphemes, the word classes of
 * `w b e ge iw aw *` by script, screen cells, and the text work of a few
 * commands (CTRL-A, `g?`, `~`; `gq` is `textFormat.ts`).
 *
 * Indices here are 0-based UTF-16 offsets into one line's text (a `Pos`'s
 * `column` minus one).
 */
import { WIDE_PUNCTUATION } from "../../model/japaneseText";
import { clamp } from "../../model/clamp";
import { splitsPair } from "../../model/splitsPair";
import type { TextSpan } from "../../model/textParts";
import { escapeRegExp } from "../../model/regExp";
import { charCells } from "../../model/terminalCells";
import { GRAPHEMES, graphemes } from "../../model/graphemes";

// ---- graphemes --------------------------------------------------------------

/**
 * A character after which, and before which, a grapheme always breaks:
 * printable ASCII, and the Han, Hiragana and Katakana letters (their
 * Grapheme_Cluster_Break is Other, and two Others always break: UAX #29,
 * GB999). The half-width voiced marks are Extend.
 */
const PLAIN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function plainAt(text: string, i: number): boolean {
  const c = text.charCodeAt(i);
  if (c >= 0x20 && c < 0x7f) return true;
  if (c < 0x3000 || c === 0xff9e || c === 0xff9f) return false;
  if (c >= 0xd800 && c <= 0xdfff) return false;
  return PLAIN.test(text[i]);
}

/** Whether a grapheme surely breaks at offset `i` (between two plain characters, or an end). */
function surelyBreaks(text: string, i: number): boolean {
  return (
    i <= 0 || i >= text.length || (plainAt(text, i - 1) && plainAt(text, i))
  );
}

/**
 * The grapheme holding offset `index` (`0 <= index < text.length`): the
 * text is segmented only between the nearest places around it where a
 * grapheme surely breaks, so a step on a line of megabytes costs a few
 * characters, not the line.
 */
function holding(text: string, index: number): TextSpan {
  let from = index;
  while (!surelyBreaks(text, from)) from--;
  let to = index + 1;
  while (!surelyBreaks(text, to)) to++;
  const segment = GRAPHEMES.segment(text.slice(from, to)).containing(
    index - from,
  );
  if (!segment) return { start: index, end: index + 1 };
  return {
    start: from + segment.index,
    end: from + segment.index + segment.segment.length,
  };
}

/** Where the grapheme holding offset `index` starts; `text.length` at or past the end. */
export function graphemeStart(text: string, index: number): number {
  if (index >= text.length) return text.length;
  if (index <= 0) return 0;
  return holding(text, index).start;
}

/** The offset just after the grapheme holding `index` (the next one's start). */
export function nextGrapheme(text: string, index: number): number {
  if (index >= text.length) return text.length;
  return holding(text, Math.max(0, index)).end;
}

/** The grapheme at `index`; "" past the text's end. */
export function graphemeAt(text: string, index: number): string {
  return text.slice(index, nextGrapheme(text, index));
}

/** The column of the grapheme before `column` on the line (1-based), or `undefined` at its start. */
export function columnBefore(text: string, column: number): number | undefined {
  if (column <= 1 || text.length === 0) return undefined;
  return graphemeStart(text, Math.min(column - 2, text.length - 1)) + 1;
}

/** The column of the grapheme after the one at `column` (1-based), or `undefined` past the last. */
export function columnAfter(text: string, column: number): number | undefined {
  if (column - 1 >= text.length) return undefined;
  const next = nextGrapheme(text, column - 1);
  return next < text.length ? next + 1 : undefined;
}

/** Which of `units`, a line's graphemes, stands at `column` (1-based); their count past the last. */
export function graphemeAtColumn(
  units: ReturnType<typeof graphemes>,
  column: number,
): number {
  const found = units.findIndex((g) => g.index >= column - 1);
  return found < 0 ? units.length : found;
}

/** The start of the grapheme before the one at `index`; 0 at the start. */
export function previousGrapheme(text: string, index: number): number {
  const start = graphemeStart(text, index);
  return start === 0 ? 0 : graphemeStart(text, start - 1);
}

/** The start of the line's last grapheme; 0 on an empty line. */
export function lastGraphemeStart(text: string): number {
  return text.length === 0 ? 0 : graphemeStart(text, text.length - 1);
}

/** The blanks `text` begins with: a line's indent. */
export function indentOf(text: string): string {
  return /^[ \t]*/u.exec(text)?.[0] ?? "";
}

/** Whether `column` of the line `text` is at or before its first non-blank. */
export const isInIndent = (text: string, column: number): boolean =>
  column <= indentOf(text).length + 1;

/** `text` without the blanks it begins with. */
export const withoutIndent = (text: string): string =>
  text.slice(indentOf(text).length);

/** `text` without the blanks it ends with. */
export function withoutTrailingBlanks(text: string): string {
  return text.replace(/[ \t]+$/u, "");
}

/**
 * Where the line's first non-blank is, as `^` finds it: the last grapheme of
 * a line of blanks alone, 0 on an empty one. A blank is a space or a tab; the
 * full-width space is a character.
 */
export function firstNonBlankIndex(text: string): number {
  const indent = indentOf(text).length;
  return indent < text.length ? indent : lastGraphemeStart(text);
}

// ---- word classes by script ------------------------------------------------

/**
 * Vim's `utf_class`, with a class of its own for each CJK script, so a word
 * ends where the script changes (漢字 / ひらがな / カタカナ / ＡＢＣ).
 */
export const ScriptClass = {
  Blank: 0,
  Punctuation: 1,
  Word: 2,
  Emoji: 3,
  CjkPunctuation: 4,
  Hiragana: 5,
  Katakana: 6,
  Kanji: 7,
  FullwidthAlnum: 8,
  Hangul: 9,
} as const;
export type ScriptClass = (typeof ScriptClass)[keyof typeof ScriptClass];

/** Vim's class 0 past ASCII: the spaces, and the zero-width one. */
const BLANK = /[\p{Z}\u200b]/u;
/** Combining marks, ZWJ, emoji modifiers and variation selectors: the class of the character before. */
const INHERIT = /[\p{M}\u200d\p{Emoji_Modifier}]/u;
const CLASSES: readonly (readonly [RegExp, ScriptClass])[] = [
  [BLANK, ScriptClass.Blank],
  [/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u, ScriptClass.Emoji],
  [/\p{Script=Hiragana}/u, ScriptClass.Hiragana],
  // ー ｰ and the halfwidth voiced marks are Common, but katakana's (and ー
  // after hiragana is hiragana's, `scriptClassAt`).
  [/[\p{Script=Katakana}\u30fc\uff70\uff9e\uff9f]/u, ScriptClass.Katakana],
  // 々 〇 are Han; 〆 is not, but is written as a kanji.
  [/[\p{Script=Han}\u3006]/u, ScriptClass.Kanji],
  [/\p{Script=Hangul}/u, ScriptClass.Hangul],
  [/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/u, ScriptClass.FullwidthAlnum],
  [
    new RegExp(
      `[\\u3001-\\u303f\\u30a0\\u30fb\\ufe30-\\ufe4f${WIDE_PUNCTUATION}]`,
      "u",
    ),
    ScriptClass.CjkPunctuation,
  ],
  // U+FEFF, the zero-width no-break space, joins the word around it.
  [/[\p{L}\p{N}_\ufeff]/u, ScriptClass.Word],
];

function classOfCodePoint(cp: number): ScriptClass | undefined {
  if (cp < 0x80) {
    if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      return ScriptClass.Blank;
    }
    return (cp >= 0x30 && cp <= 0x39) ||
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x61 && cp <= 0x7a) ||
      cp === 0x5f
      ? ScriptClass.Word
      : ScriptClass.Punctuation;
  }
  const ch = String.fromCodePoint(cp);
  if (INHERIT.test(ch)) return undefined;
  for (const [re, cls] of CLASSES) if (re.test(ch)) return cls;
  return ScriptClass.Punctuation;
}

/** The code point the UTF-16 unit at `index` belongs to, and where it starts. */
function codePointAt(
  text: string,
  index: number,
): { cp: number; start: number } {
  const start = splitsPair(text, index) ? index - 1 : index;
  return { cp: text.codePointAt(start) ?? 0, start };
}

/**
 * The script class of the character at `index` (either half of a surrogate
 * pair is the pair; a combining mark is its base character's). Past the end,
 * Blank.
 */
export function scriptClassAt(text: string, index: number): ScriptClass {
  let i = index;
  while (i >= 0 && i < text.length) {
    const { cp, start } = codePointAt(text, i);
    const cls = classOfCodePoint(cp);
    if (
      cls === ScriptClass.Katakana &&
      (cp === 0x30fc || cp === 0xff70) &&
      start > 0 &&
      scriptClassAt(text, start - 1) === ScriptClass.Hiragana
    ) {
      return ScriptClass.Hiragana; // ー lengthens the kana before it: すごーい is one word
    }
    if (cls !== undefined) return cls;
    i = start - 1;
  }
  return i < 0 && index < text.length ? ScriptClass.Word : ScriptClass.Blank;
}

/**
 * The class of the character at `index` for `w b e ge iw aw *`, as Vim's
 * utf_class: 0 blank (past the end too, and the ideographic space), 1
 * punctuation (of every script), 2 keyword, 3 emoji, and a class of its own
 * for kanji, hiragana, katakana, fullwidth letters and digits, and hangul.
 * `big` (WORD) folds every non-blank into 2.
 */
export function charClassAt(text: string, index: number, big: boolean): number {
  if (index < 0 || index >= text.length) return ScriptClass.Blank;
  const cls = scriptClassAt(text, index);
  if (cls === ScriptClass.Blank) return ScriptClass.Blank;
  if (big) return ScriptClass.Word;
  return cls === ScriptClass.CjkPunctuation ? ScriptClass.Punctuation : cls;
}

/** Whether a `charClassAt` class is a keyword one (the word `*` searches for, what `\<` starts). */
export function isKeywordClass(cls: number): boolean {
  return cls === ScriptClass.Word || cls >= ScriptClass.Hiragana;
}

/** Where the word before `index` starts, as `CTRL-W` deletes it: the blanks before `index`, then a run of one class. */
export function wordStartBefore(text: string, index: number): number {
  const classBefore = (at: number) =>
    charClassAt(text, previousGrapheme(text, at), false);
  let i = index;
  while (i > 0 && classBefore(i) === ScriptClass.Blank)
    i = previousGrapheme(text, i);
  if (i === 0) return 0;
  const cls = classBefore(i);
  while (i > 0 && classBefore(i) === cls) i = previousGrapheme(text, i);
  return i;
}

/**
 * The keyword under or after `offset` on a line, else what is there up to the
 * next blank, from where its own kind of character starts (`.` of `foo.`):
 * the word `*` and `gb` take.
 */
export function keywordAt(
  text: string,
  offset: number,
):
  | (TextSpan & {
      readonly text: string;
      /** It is a keyword, which has an edge a match may be held to (`wordPattern`). */
      readonly keyword: boolean;
    })
  | undefined {
  const run = (
    from: number,
    same: (index: number) => boolean,
    before = same,
  ) => {
    let start = from;
    let end = from;
    while (start > 0 && before(start - 1)) start--;
    while (end < text.length && same(end)) end++;
    return { start, end, text: text.slice(start, end) };
  };
  const classAt = (index: number) => charClassAt(text, index, false);
  const alike = (from: number) => {
    const cls = classAt(from);
    return (index: number) => classAt(index) === cls;
  };
  let k = offset;
  while (k < text.length && !isKeywordClass(classAt(k))) k++;
  if (k < text.length) {
    return { ...run(k, alike(k)), keyword: true };
  }
  let c = offset;
  while (c < text.length && isBlank(text[c])) c++;
  if (c >= text.length) return undefined;
  const word = run(c, (index) => !isBlank(text[index]), alike(c));
  return { ...word, keyword: false };
}

/** A regular expression's source for one character of a keyword class. */
function classSource(cls: number): string {
  const sourceOf = (one: number) =>
    CLASSES.find(([, named]) => named === one)?.[0].source ?? "";
  if (cls !== ScriptClass.Word) return sourceOf(cls);
  // A letter of a script with a class of its own is that class's.
  const others = CLASSES.map(([, named]) => named).filter(
    (named) => named !== cls && isKeywordClass(named),
  );
  return `(?:(?!${others.map(sourceOf).join("|")})${sourceOf(cls)})`;
}

/**
 * The regular expression that finds `text` as it is; `whole`: as a word of
 * its own (Vim's `\<text\>`), where the characters beside it are of another
 * class than its first and its last. ー after hiragana, and a combining
 * mark, go on with the word before them (`scriptClassAt`).
 */
export function wordPattern(text: string, whole: boolean): string {
  const escaped = escapeRegExp(text);
  if (!whole) return escaped;
  const last = charClassAt(text, lastGraphemeStart(text), false);
  const after = [
    classSource(last),
    "\\p{M}",
    ...(last === ScriptClass.Hiragana ? ["[\\u30fc\\uff70]"] : []),
  ].join("|");
  return `(?<!${classSource(charClassAt(text, 0, false))})${escaped}(?!${after})`;
}

/** A space or a tab (Vim's `VIM_ISWHITE`). */
export function isBlank(ch: string | undefined): boolean {
  return ch === " " || ch === "\t";
}

/** A line with nothing on it but blanks, or nothing at all. */
export function isBlankLine(line: string): boolean {
  return /^[ \t]*$/u.test(line);
}

/** How many of the characters `escapes` stand right before `index`: an odd run escapes what is there. */
export function escapesBefore(
  text: string,
  index: number,
  escapes: string,
): number {
  let n = 0;
  while (index - n > 0 && escapes.includes(text[index - n - 1])) n++;
  return n;
}

/** Whether the character at `index` has an odd number of backslashes before it. */
export function isEscaped(text: string, index: number): boolean {
  return escapesBefore(text, index, "\\") % 2 === 1;
}

/** `text` without the line end (`\n` or `\r\n`) that ends its last line, if it has one. */
export function withoutFinalLineEnd(text: string): string {
  if (!text.endsWith("\n")) return text;
  return text.slice(0, text.endsWith("\r\n") ? -2 : -1);
}

// ---- screen cells -----------------------------------------------------------

/**
 * An emoji two cells wide though it is a narrow character as a text: one past
 * U+1F200 (below, `©` `☀` and the letters `🅰` `🅿` are text), or one asked
 * for as a picture.
 */
const PICTURE = /^(?=[\u{1f200}-\u{1ffff}])\p{Emoji}|^\p{Emoji}\ufe0f/u;

/** The cells a grapheme takes on screen in a monospace grid: 2 for East Asian wide and emoji. */
export function cellWidth(grapheme: string): 1 | 2 {
  return charCells(grapheme) === 2 || PICTURE.test(grapheme) ? 2 : 1;
}

/** The cells a grapheme takes from screen column `at` on: a tab goes to the next stop. */
export function cellsAt(grapheme: string, at: number, tabSize: number): number {
  return grapheme === "\t" ? tabSize - (at % tabSize) : cellWidth(grapheme);
}

/** The screen cells of `text` from column 0. */
export function cellsOf(text: string, tabSize: number): number {
  return vcolOf(text, text.length, tabSize);
}

/** The blanks from the end of `text` to screen column `column`. */
export const blanksTo = (column: number, text: string, tabSize: number) =>
  " ".repeat(Math.max(0, column - cellsOf(text, tabSize)));

/** The screen column (0-based) where the grapheme at `index` starts: tabs to `tabSize`, wide graphemes two. */
export function vcolOf(text: string, index: number, tabSize: number): number {
  let v = 0;
  for (const g of graphemes(text)) {
    if (g.index >= index) return v;
    v += cellsAt(g.text, v, tabSize);
  }
  return v + Math.max(0, index - text.length);
}

/** The grapheme covering screen column `vcol`, or `text.length` and the columns past the end. */
export function colOfVcol(
  text: string,
  vcol: number,
  tabSize: number,
): { col: number; past: number } {
  let v = 0;
  for (const g of graphemes(text)) {
    const w = cellsAt(g.text, v, tabSize);
    if (vcol < v + w) return { col: g.index, past: 0 };
    v += w;
  }
  return { col: text.length, past: vcol - v };
}

// ---- case and rot13 --------------------------------------------------------

/** U+0345, the iota under a Greek vowel: `ᾳ` is written with it, and its capital `ᾼ` keeps it. */
const IOTA_SUBSCRIPT = "\u0345";

const oneCharacter = (s: string): boolean =>
  s.length === String.fromCodePoint(s.codePointAt(0) ?? 0).length;

/**
 * The capital of one character, itself one character as Vim's are: a letter
 * with none of its own (`ß` whose is `SS`, `ŉ`, `ﬁ`) is itself.
 */
export function upperOf(ch: string): string {
  const up = ch.toUpperCase();
  if (oneCharacter(up)) return up;
  const parts = ch.normalize("NFD").split(IOTA_SUBSCRIPT);
  if (parts.length === 1) return ch;
  const kept = parts.join("").toUpperCase() + IOTA_SUBSCRIPT;
  const composed = kept.normalize("NFC");
  return oneCharacter(composed) ? composed : ch;
}

/** The small letter of one character, itself one character (`İ` is `i`). */
export function lowerOf(ch: string): string {
  return String.fromCodePoint(ch.toLowerCase().codePointAt(0) ?? 0);
}

/** `s` with each character in the case `of` gives it. */
export const inCase = (s: string, of: (ch: string) => string): string =>
  Array.from(s, of).join("");

export const toggleCase = (s: string): string =>
  inCase(s, (ch) => {
    const up = upperOf(ch);
    return ch === up ? lowerOf(ch) : up;
  });

export function rot13(s: string): string {
  return s.replace(/[A-Za-z]/gu, (c) => {
    const base = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

// ---- CTRL-A / CTRL-X --------------------------------------------------------

/** The number replaced, and what by. */
export interface NumberEdit extends TextSpan {
  readonly text: string;
  /** Where the cursor goes: the last character of the new number. */
  readonly cursor: number;
}

/**
 * Vim's CTRL-A on `text` from `col`: the number under or after the cursor
 * (`editor.number_formats` "bin,hex", Neovim's default: 0x / 0b prefixes, decimal with a
 * leading `-`), plus `delta`. `fromStart` (visual mode) looks from `col` but
 * never backwards past it. Leading zeros keep the width; hex keeps its case.
 */
export function addToNumber(
  text: string,
  col: number,
  delta: number,
  nrformats: readonly string[],
  fromStart = false,
): NumberEdit | undefined {
  const hex = nrformats.includes("hex");
  const bin = nrformats.includes("bin");
  const alpha = nrformats.includes("alpha");
  // A hex or binary literal containing (or right after) the cursor.
  const literal = (
    prefixes: string,
    digits: RegExp,
    enabled: boolean,
  ): TextSpan | undefined => {
    if (!enabled) return undefined;
    const re = new RegExp(`0[${prefixes}]${digits.source}+`, "gu");
    for (const m of text.matchAll(re)) {
      const s = m.index;
      const e = s + m[0].length;
      if (e > col && (fromStart ? s >= col : true)) {
        if (s <= col || !/[0-9]/u.test(text.slice(col, s))) {
          return { start: s, end: e };
        }
        return undefined;
      }
    }
    return undefined;
  };
  // The first digit at or after the cursor (back to the start of the number under it).
  let d = col;
  if (!fromStart) {
    while (
      d > 0 &&
      /[0-9]/u.test(text[d - 1] ?? "") &&
      /[0-9]/u.test(text[d] ?? "")
    ) {
      d--;
    }
  }
  while (d < text.length && !/[0-9]/u.test(text[d])) d++;
  const hexLiteral = literal("xX", /[0-9A-Fa-f]/u, hex);
  const binLiteral = literal("bB", /[01]/u, bin);
  const radixLiteral = [
    hexLiteral && { ...hexLiteral, radix: 16 },
    binLiteral && { ...binLiteral, radix: 2 },
  ]
    .filter((x): x is TextSpan & { radix: number } => !!x)
    .sort((a, b) => a.start - b.start)[0];
  if (alpha) {
    let a = col;
    while (a < text.length && !/[A-Za-z0-9]/u.test(text[a])) a++;
    if (
      a < text.length &&
      /[A-Za-z]/u.test(text[a]) &&
      (d >= text.length || a < d) &&
      (!radixLiteral || a < radixLiteral.start)
    ) {
      const c = text.charCodeAt(a);
      const base = c >= 97 ? 97 : 65;
      const n = clamp(c - base + delta, 0, 25);
      return {
        start: a,
        end: a + 1,
        text: String.fromCharCode(base + n),
        cursor: a,
      };
    }
  }
  if (radixLiteral && (d >= text.length || radixLiteral.start <= d)) {
    const { start, end, radix } = radixLiteral;
    const digits = text.slice(start + 2, end);
    let value = BigInt((radix === 16 ? "0x" : "0b") + digits);
    const width = BigInt(radix === 16 ? 4 * digits.length : digits.length);
    const mod = 1n << (width > 64n ? width : 64n);
    value = (((value + BigInt(delta)) % mod) + mod) % mod;
    let s = value.toString(radix);
    if (radix === 16 && /[A-F]/u.test(digits) && !/[a-f]/u.test(digits)) {
      s = s.toUpperCase();
    }
    s = s.padStart(digits.length, "0");
    const out = text.slice(start, start + 2) + s;
    return { start, end, text: out, cursor: start + out.length - 1 };
  }
  if (d >= text.length) return undefined;
  let e = d;
  while (e < text.length && /[0-9]/u.test(text[e])) e++;
  let start = d;
  let negative = false;
  if (d > 0 && text[d - 1] === "-" && (!fromStart || d - 1 >= col)) {
    negative = true;
    start = d - 1;
  }
  const digits = text.slice(d, e);
  let value = BigInt(digits) * (negative ? -1n : 1n) + BigInt(delta);
  const neg = value < 0n;
  if (neg) value = -value;
  let s = value.toString();
  if (digits.startsWith("0")) s = s.padStart(digits.length, "0");
  const out = (neg ? "-" : "") + s;
  return { start, end: e, text: out, cursor: start + out.length - 1 };
}

/** `text` with its control characters as Vim shows them: `^X`, a line break `^J`. */
export function controlsShown(text: string): string {
  // eslint-disable-next-line no-control-regex -- the control characters are what it shows
  return text.replace(/[\0-\x1f\x7f]/gu, (c) =>
    c === "\x7f" ? "^?" : `^${String.fromCharCode(c.charCodeAt(0) + 64)}`,
  );
}
