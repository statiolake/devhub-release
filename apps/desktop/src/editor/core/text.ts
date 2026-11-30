/**
 * Text helpers with no editor state: graphemes, the word classes of
 * `w b e ge iw aw *` by script, screen cells, and the text work of a few
 * commands (CTRL-A, `g?`, `~`, `gq`). Ported from devhubVim's
 * `common/vimText.ts` and VS Code overlay's `scriptWordBoundaries.ts`
 * (`git show e9f5c8d6^:…`), where the script classes were a switch in VS
 * Code's core; here they are simply the rule.
 *
 * Indices here are 0-based UTF-16 offsets into one line's text (a `Pos`'s
 * `column` minus one).
 */

// ---- graphemes --------------------------------------------------------------

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface Grapheme {
  /** The UTF-16 offset it starts at. */
  readonly index: number;
  readonly text: string;
}

/** The line's graphemes (user-perceived characters), in order. */
export function graphemes(text: string): Grapheme[] {
  return [...SEGMENTER.segment(text)].map((s) => ({
    index: s.index,
    text: s.segment,
  }));
}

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
function holding(text: string, index: number): { start: number; end: number } {
  let from = index;
  while (!surelyBreaks(text, from)) from--;
  let to = index + 1;
  while (!surelyBreaks(text, to)) to++;
  const segment = SEGMENTER.segment(text.slice(from, to)).containing(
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

/** The start of the grapheme before the one at `index`; 0 at the start. */
export function previousGrapheme(text: string, index: number): number {
  const start = graphemeStart(text, index);
  return start === 0 ? 0 : graphemeStart(text, start - 1);
}

/** The start of the line's last grapheme; 0 on an empty line. */
export function lastGraphemeStart(text: string): number {
  return text.length === 0 ? 0 : graphemeStart(text, text.length - 1);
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

const BLANK = /[\s\u00a0\u3000]/u;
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
    /[\u3001-\u303f\u30a0\u30fb\ufe30-\ufe4f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u,
    ScriptClass.CjkPunctuation,
  ],
  [/[\p{L}\p{N}_]/u, ScriptClass.Word],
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
  const unit = text.charCodeAt(index);
  if (unit >= 0xdc00 && unit <= 0xdfff && index > 0) {
    const high = text.charCodeAt(index - 1);
    if (high >= 0xd800 && high <= 0xdbff) {
      return { cp: text.codePointAt(index - 1) ?? unit, start: index - 1 };
    }
  }
  return { cp: text.codePointAt(index) ?? unit, start: index };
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

export function isBlank(ch: string): boolean {
  return ch === " " || ch === "\t";
}

// ---- screen cells -----------------------------------------------------------

const WIDE =
  /^(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\ufe30-\ufe4f\uff01-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}|\p{Regional_Indicator})/u;
/** Halfwidth katakana and its marks are Katakana but one cell. */
const HALFWIDTH = /^[\uff61-\uff9f]/u;

/** The cells a grapheme takes on screen in a monospace grid: 2 for East Asian wide and emoji. */
export function cellWidth(grapheme: string): 1 | 2 {
  return WIDE.test(grapheme) && !HALFWIDTH.test(grapheme) ? 2 : 1;
}

/** The screen column (0-based) where the grapheme at `index` starts: tabs to `tabSize`, wide graphemes two. */
export function vcolOf(text: string, index: number, tabSize: number): number {
  let v = 0;
  for (const g of graphemes(text)) {
    if (g.index >= index) return v;
    v = g.text === "\t" ? v + tabSize - (v % tabSize) : v + cellWidth(g.text);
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
    const w = g.text === "\t" ? tabSize - (v % tabSize) : cellWidth(g.text);
    if (vcol < v + w) return { col: g.index, past: 0 };
    v += w;
  }
  return { col: text.length, past: vcol - v };
}

// ---- case and rot13 --------------------------------------------------------

export function toggleCase(s: string): string {
  let out = "";
  for (const ch of s) {
    const up = ch.toUpperCase();
    out += ch === up ? ch.toLowerCase() : up;
  }
  return out;
}

export function rot13(s: string): string {
  return s.replace(/[A-Za-z]/gu, (c) => {
    const base = c <= "Z" ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

// ---- CTRL-A / CTRL-X --------------------------------------------------------

export interface NumberEdit {
  /** Replaced offsets [start, end). */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Where the cursor goes: the last character of the new number. */
  readonly cursor: number;
}

/**
 * Vim's CTRL-A on `text` from `col`: the number under or after the cursor
 * ('nrformats' "bin,hex", Neovim's default: 0x / 0b prefixes, decimal with a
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
  ): { start: number; end: number } | undefined => {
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
    .filter((x): x is { start: number; end: number; radix: number } => !!x)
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
      const n = Math.max(0, Math.min(25, c - base + delta));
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
    if (s.length < digits.length) s = "0".repeat(digits.length - s.length) + s;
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
  if (digits.length > 1 && digits[0] === "0" && s.length < digits.length) {
    s = "0".repeat(digits.length - s.length) + s;
  }
  const out = (neg ? "-" : "") + s;
  return { start, end: e, text: out, cursor: start + out.length - 1 };
}

// ---- gq / gw ----------------------------------------------------------------

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * Vim's internal formatter (gw, and gq without a formatter): each paragraph
 * (lines separated by blank lines) is joined and re-broken at `width`,
 * keeping the first line's indent and a common comment leader (`leader`,
 * e.g. "//"), as with 'formatoptions' "tcq". Widths are screen cells.
 */
export function formatLines(
  lines: readonly string[],
  width: number,
  leader: string | undefined,
  tabSize: number,
): string[] {
  const out: string[] = [];
  let paragraph: string[] = [];
  const cells = (s: string) => vcolOf(s, s.length, tabSize);
  const flush = () => {
    if (paragraph.length === 0) return;
    const first = paragraph[0];
    let prefix = /^\s*/u.exec(first)?.[0] ?? "";
    let strip = (l: string) => l.trim();
    if (leader) {
      const re = new RegExp(`^(\\s*${escapeRegExp(leader)}\\s?)`, "u");
      const m = re.exec(first);
      if (m && paragraph.every((l) => re.test(l))) {
        prefix = m[1].endsWith(" ") ? m[1] : m[1] + " ";
        const lead = new RegExp(`^\\s*${escapeRegExp(leader)}`, "u");
        strip = (l) => l.replace(lead, "").trim();
      }
    }
    const words = paragraph
      .map(strip)
      .join(" ")
      .split(/\s+/u)
      .filter((w) => w.length > 0);
    const prefixWidth = cells(prefix);
    let line = "";
    for (const w of words) {
      if (line && prefixWidth + cells(line) + 1 + cells(w) > width) {
        out.push(prefix + line);
        line = w;
      } else {
        line = line ? line + " " + w : w;
      }
    }
    out.push((prefix + line).replace(/\s+$/u, ""));
    paragraph = [];
  };
  const lead = leader
    ? new RegExp(`^\\s*${escapeRegExp(leader)}`, "u")
    : undefined;
  for (const l of lines) {
    const body = lead ? l.replace(lead, "") : l;
    if (!body.trim()) {
      flush();
      out.push(l);
    } else {
      paragraph.push(l);
    }
  }
  flush();
  return out;
}
