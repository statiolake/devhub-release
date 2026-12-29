/**
 * The rules behind Vim's 'formatoptions' (`:help fo-table`,
 * `docs/editor.md` "Formatting and joining"), each once, for every command
 * that joins or breaks lines:
 *
 * - **The comment leader of a line** (`leaderAt`): the language's line
 *   comment (`CommandContext.language`, Monaco's language configuration),
 *   repeated or followed by `!` (`///`, `//!`, `---`), at the line's start
 *   after its indent, with the blanks after it. A language with no line
 *   comment (plain text, Markdown, one whose configuration has not loaded)
 *   takes Vim's default line leaders, `//` `#` `%`. `J` (`j`), typing
 *   (`c`), `<CR>` `o` `O` (`r` `o`) and `gq` (`q`) all ask this.
 * - **What goes between two joined pieces** (`joinStep`): Neovim's
 *   `do_join`, with its multibyte rules (`M`, `B`), `editor.join_spaces`,
 *   and the leader dropped (`j`). `J`, `gJ`, `:join` and `gq` all join
 *   through it.
 * - **Where a line may break** (`findBreak`): Neovim's `internal_format`,
 *   scanning back from the character typed: at blanks, and with `m`
 *   before or after a character above U+00FF where the line-break
 *   prohibitions (kinsoku) allow (`allowBreak`); `1`, `p` and `]` refine
 *   it. Typing (`t` `c`) and `gq` both break through `wrapLine`.
 *
 * Positions are 0-based UTF-16 offsets into one line; a character is a
 * grapheme (a base and its combining marks, a surrogate pair), measured in
 * screen cells (`text.ts` `cellWidth`: CJK is two).
 */

import type { EditorSettingValue } from "../../model/editorSettings";
import { GRAPHEMES } from "../../model/graphemes";
import type { TextSpan } from "../../model/textParts";
import type { IndentOptions } from "./buffer";
import type { Language } from "./languageFeatures";
import {
  cellsAt,
  cellsOf,
  indentOf,
  isBlank,
  isBlankLine,
  lastGraphemeStart,
  withoutIndent,
  withoutTrailingBlanks,
  blanksTo,
} from "./text";

// ---- the settings -------------------------------------------------------------------

/** How a line breaks (`findBreak`). */
export interface BreakRules {
  /** `editor.break_at_multibyte` (Vim's `m`). */
  readonly multibyte: boolean;
  /** `editor.hang_punctuation` (Vim's `]` off). */
  readonly hang: boolean;
  /** `editor.break_after_one_letter_word` (Vim's `1` off). */
  readonly afterOneLetter: boolean;
  /** `editor.break_after_single_spaced_period` (Vim's `p` off). */
  readonly afterSingleSpacedPeriod: boolean;
}

export type JoinMultibyte =
  EditorSettingValue<"editor.join_space_at_multibyte">;

/** The settings in effect (`options/formatoptions.ts` `formatSettings`). */
export interface FormatSettings extends Omit<IndentOptions, "indentSize"> {
  readonly textWidth: number;
  /** The comment tokens of the language (`commentTokens`). */
  readonly tokens: readonly string[];
  readonly joinSpaces: boolean;
  readonly joinMultibyte: JoinMultibyte;
  readonly joinRemovesLeader: boolean;
  readonly wrapText: boolean;
  readonly wrapComments: boolean;
  readonly wrapLongLines: boolean;
  readonly leaderOnEnter: boolean;
  readonly leaderOnOpen: boolean;
  readonly formatComments: boolean;
  readonly numberedLists: boolean;
  readonly secondLineIndent: boolean;
  readonly trailingBlank: boolean;
  readonly breaks: BreakRules;
}

// ---- characters ----------------------------------------------------------------------

/** The code point a grapheme is (its base); 0 for none. */
const cp = (g: string | undefined) => (g ? (g.codePointAt(0) ?? 0) : 0);

/** No line may start with these (Neovim's `utf_allow_break_before`). */
const NO_BREAK_BEFORE = codePoints(
  "!%),:;>?]}" +
    "’”†‡…‰‱‼⁇⁈⁉℃℉" +
    "、。〉》」』】〕〗〙〛" +
    "！），．：；？］｝",
);
/** No line may end with these (Neovim's `utf_allow_break_after`). */
const NO_BREAK_AFTER = codePoints("([<`{‘“〈《「『【〔〖〘〚（［｛");

/** The code points `text` is written with. */
function codePoints(text: string): ReadonlySet<number> {
  return new Set(Array.from(text, cp));
}

const allowBefore = (c: number) => !NO_BREAK_BEFORE.has(c);

/** Whether a line may break between `a` and `b` (Neovim's `utf_allow_break`). */
export function allowBreak(a: number, b: number): boolean {
  if (a === b && (a === 0x2014 || a === 0x2026)) return false; // —— ……
  return !NO_BREAK_AFTER.has(a) && allowBefore(b);
}

/** Punctuation that takes no space beside it (Neovim's `utf_eat_space`). */
function eatsSpace(c: number): boolean {
  return (
    (c >= 0x2000 && c <= 0x206f) ||
    (c >= 0x2e00 && c <= 0x2e7f) ||
    (c >= 0x3000 && c <= 0x303f) ||
    (c >= 0xff01 && c <= 0xff0f) ||
    (c >= 0xff1a && c <= 0xff20) ||
    (c >= 0xff3b && c <= 0xff40) ||
    (c >= 0xff5b && c <= 0xff65)
  );
}

/** The last grapheme of `text` (a base with its marks, a surrogate pair); nothing of nothing. */
function lastGrapheme(text: string): string {
  return text.slice(lastGraphemeStart(text));
}

// ---- the comment leader of a line -------------------------------------------------

/** Vim's default 'comments' that are a line's leader, for a language with no comment syntax. */
const DEFAULT_TOKENS = ["//", "#", "%"] as const;

/** The line comment tokens of a language (`leaderAt`). */
export function commentTokens(language: Language): readonly string[] {
  return language.lineComment !== undefined
    ? [language.lineComment]
    : DEFAULT_TOKENS;
}

/** A line's comment leader: from the indent's end to past the token and the blanks after it. */
export interface Leader extends TextSpan {
  /** The token as written (`//`, `///`, `//!`). */
  readonly token: string;
}

/** The token of `tokens` written at `at` in `line`, with its repeats and a `!`. */
function tokenAt(
  line: string,
  at: number,
  tokens: readonly string[],
): string | undefined {
  for (const token of tokens) {
    if (token === "" || !line.startsWith(token, at)) continue;
    let end = at + token.length;
    const last = token[token.length - 1];
    while (line[end] === last) end++;
    if (line[end] === "!") end++;
    return line.slice(at, end);
  }
  return undefined;
}

/** The comment leader `line` starts with, after its indent, or `undefined`. */
export function leaderAt(
  line: string,
  tokens: readonly string[],
): Leader | undefined {
  const start = indentOf(line).length;
  const token = tokenAt(line, start, tokens);
  if (token === undefined) return undefined;
  let end = start + token.length;
  while (isBlank(line[end])) end++;
  return { start, token, end };
}

/** `leaderAt` as formatting knows it: none unless comments are formatted (`editor.format_comments`). */
export function formattedLeader(
  line: string,
  settings: FormatSettings,
): Leader | undefined {
  return settings.formatComments ? leaderAt(line, settings.tokens) : undefined;
}

/** Whether `line` ends in a line comment: a token at its start or after a blank (`int i; // x`). */
export function endsInComment(
  line: string,
  tokens: readonly string[],
): boolean {
  for (let i = 0; i < line.length; i++)
    if ((i === 0 || isBlank(line[i - 1])) && tokenAt(line, i, tokens))
      return true;
  return false;
}

// ---- joining ------------------------------------------------------------------------

/** How a join treats the joined line (`joinStep`). */
export interface JoinRules {
  /** `J` (true) or `gJ` (false): leading blanks dropped and a space put between. */
  readonly spaces: boolean;
  readonly joinSpaces: boolean;
  readonly multibyte: JoinMultibyte;
  /** The tokens whose leader is dropped (`editor.join_removes_comment_leader`), or none. */
  readonly tokens: readonly string[];
}

/** The rules `J` (`spaces`) or `gJ` join by, from the settings. */
export function joinRules(
  settings: FormatSettings,
  spaces: boolean,
): JoinRules {
  return {
    spaces,
    joinSpaces: settings.joinSpaces,
    multibyte: settings.joinMultibyte,
    tokens: settings.joinRemovesLeader ? settings.tokens : [],
  };
}

/**
 * `next` joined after `before` (Neovim's `do_join`): how much of `next`'s
 * start is dropped and what goes between. The leader of `next` is dropped
 * when `before` (the line above as it was) ends in a comment; with
 * `spaces` its blanks and the indent go too, and one space goes between
 * unless `next` is empty or starts with `)`, `before` ends in a tab or a
 * space (kept as the space), or a multibyte character meets as
 * `editor.join_space_at_multibyte` says.
 */
export function joinStep(
  before: string,
  beforeLine: string,
  next: string,
  rules: JoinRules,
): { readonly drop: number; readonly separator: string } {
  let drop = 0;
  if (rules.tokens.length > 0 && endsInComment(beforeLine, rules.tokens)) {
    const leader = leaderAt(next, rules.tokens);
    if (leader)
      drop = rules.spaces ? leader.end : leader.start + leader.token.length;
  }
  if (!rules.spaces) return { drop, separator: "" };
  while (isBlank(next[drop])) drop++;
  const rest = next.slice(drop);
  if (rest === "" || rest.startsWith(")") || before === "")
    return { drop, separator: "" };
  const end = lastGrapheme(before);
  if (end === "\t") return { drop, separator: "" };
  const a = cp(end);
  const b = cp(rest);
  if (rules.multibyte === "unless_either" && (a >= 0x100 || b >= 0x100))
    return { drop, separator: "" };
  if (
    rules.multibyte === "unless_both" &&
    !((b < 0x100 && !eatsSpace(a)) || (a < 0x100 && !eatsSpace(b)))
  )
    return { drop, separator: "" };
  let separator = " ";
  let stop = end;
  if (end === " ") {
    separator = "";
    stop = lastGrapheme(before.slice(0, -1));
  }
  if (rules.joinSpaces && (stop === "." || stop === "!" || stop === "?"))
    separator += " ";
  return { drop, separator };
}

// ---- breaking -------------------------------------------------------------------------

/**
 * A line as a break sees it: `head` (a new line's prefix) and then `tail`
 * from `from` on (the rest of the line being broken), segmented into
 * graphemes only as far as they are asked for, with the cells before each.
 * Only a slice of the text is segmented, doubled when more is needed, so
 * a line of megabytes costs what is looked at.
 */
class Cells {
  private limit = 256;
  private starts: number[] = [];
  private texts: string[] = [];
  private before: number[] = [0];
  private iterator!: Iterator<Intl.SegmentData>;
  private chunk = "";
  private final = false;
  private pending: Intl.SegmentData | undefined;
  readonly length: number;

  constructor(
    private readonly head: string,
    private readonly tail: string,
    private readonly from: number,
    private readonly tabSize: number,
  ) {
    this.length = head.length + tail.length - from;
    this.restart();
  }

  private restart(): void {
    const end = Math.min(this.tail.length, this.from + this.limit);
    this.chunk = this.head + this.tail.slice(this.from, end);
    this.final = end === this.tail.length;
    this.iterator = GRAPHEMES.segment(this.chunk)[Symbol.iterator]();
    this.starts = [];
    this.texts = [];
    this.before = [0];
    this.pending = undefined;
  }

  /** Whether grapheme `k` exists (segmenting up to it). */
  has(k: number): boolean {
    while (this.texts.length <= k) {
      const next = this.iterator.next();
      if (next.done) {
        // The chunk's last grapheme may go on past it: only the final one is whole.
        if (this.final) {
          if (this.pending) this.push(this.pending);
          this.pending = undefined;
          return k < this.texts.length;
        }
        this.limit *= 2;
        const known = this.texts.length;
        this.restart();
        if (known > 0) this.has(known - 1);
        continue;
      }
      if (this.pending) this.push(this.pending);
      this.pending = next.value;
    }
    return true;
  }

  private push(s: Intl.SegmentData): void {
    const v = this.before[this.before.length - 1];
    this.starts.push(s.index);
    this.texts.push(s.segment);
    this.before.push(v + cellsAt(s.segment, v, this.tabSize));
  }

  at(k: number): string | undefined {
    return k >= 0 && this.has(k) ? this.texts[k] : undefined;
  }

  /** The offset grapheme `k` starts at (the length past the end). */
  pos(k: number): number {
    return this.has(k) ? this.starts[k] : this.length;
  }

  /** The cells before grapheme `k`. */
  cellsBefore(k: number): number {
    this.has(k);
    return this.before[Math.min(k, this.before.length - 1)];
  }

  /** The grapheme starting at or after offset `pos`, looking from grapheme `k`. */
  indexOf(pos: number, k = 0): number {
    while (this.has(k) && this.starts[k] < pos) k++;
    return k;
  }

  /** Whether the text before `pos` takes more than `width` cells. */
  exceeds(pos: number, width: number): boolean {
    let k = 0;
    while (this.has(k) && this.starts[k] < pos) {
      if (this.before[k + 1] > width) return true;
      k++;
    }
    return false;
  }
}

/**
 * Where a line breaks (Neovim's `internal_format`), scanning back from the
 * character at `startPos` (the one typed, or the line's last): the
 * rightmost break that leaves at most `width` cells before it, else the
 * leftmost there is; never inside the leader (`leaderEnd`), never before
 * the line's first text. `undefined`: no break (a word with nothing to
 * break at; or, with `hang`, a closing punctuation typed just past the
 * width, which waits for the next character). The answer is the blanks of
 * the line that the break replaces, empty between two characters.
 */
export function findBreak(
  line: string,
  startPos: number,
  leaderEnd: number,
  width: number,
  tabSize: number,
  rules: BreakRules,
): TextSpan | undefined {
  return breakIn(
    new Cells("", line, 0, tabSize),
    startPos,
    leaderEnd,
    width,
    rules,
  );
}

function breakIn(
  cells: Cells,
  startPos: number,
  leaderEnd: number,
  width: number,
  rules: BreakRules,
): TextSpan | undefined {
  // Only the first `width` cells can hold a break that fits: the scan
  // starts just past them, and further right only when nothing is found
  // there (a word longer than the width), so a long line costs its width.
  let over = 0;
  while (cells.has(over) && cells.cellsBefore(over + 1) <= width) over++;
  let from = over + 2;
  for (;;) {
    const startK = cells.pos(from) >= startPos ? cells.indexOf(startPos) : -1;
    let k = startK >= 0 ? startK : from;
    // A scan starting inside blanks starts at their end.
    while (startK < 0 && isBlank(cells.at(k)) && isBlank(cells.at(k + 1))) k++;
    const found = scanBack(cells, k, startK, leaderEnd, width, rules);
    if (found === "postpone") return undefined;
    if (found !== "none") return found;
    if (startK >= 0) return undefined;
    from = from * 2 + 1;
  }
}

/** One backward scan from grapheme `from` (`breakIn`); `startK` is the typed character's, or -1 past the scan. */
function scanBack(
  cells: Cells,
  from: number,
  startK: number,
  leaderEnd: number,
  width: number,
  rules: BreakRules,
): TextSpan | "none" | "postpone" {
  const fits = (k: number) => cells.cellsBefore(k) <= width;
  let found: TextSpan | undefined;
  let skip = -1;
  let k = from;
  for (;;) {
    const cc = cells.at(k);
    if (isBlank(cc)) {
      // The blanks [j, end) before the text at `end`.
      const end = k + 1;
      let j = k;
      while (j > 0 && isBlank(cells.at(j - 1))) j--;
      if (j === 0) break; // only blanks before the text
      k = j - 1;
      if (!rules.afterSingleSpacedPeriod && cells.at(k) === "." && end - j < 2)
        continue;
      if (cells.pos(k) < leaderEnd) break;
      if (!rules.afterOneLetter) {
        if (k === 0 || cells.pos(k) <= leaderEnd) break;
        if (isBlank(cells.at(k - 1))) {
          k--;
          continue; // a one-letter word: break before it instead
        }
      }
      found = { start: cells.pos(j), end: cells.pos(end) };
      if (fits(j)) break;
      k = j;
    } else if (
      cc !== undefined &&
      rules.multibyte &&
      (cp(cc) >= 0x100 || !allowBefore(cp(cc)))
    ) {
      // After it.
      if (k !== startK) {
        if (cells.pos(k) < leaderEnd) break;
        const next = cells.at(k + 1);
        if (
          next !== undefined &&
          k + 1 !== skip &&
          allowBreak(cp(cc), cp(next))
        ) {
          const at = cells.pos(k + 1);
          found = { start: at, end: at };
          if (fits(k + 1)) break;
        }
      }
      if (k === 0) break;
      // Before it.
      const before = cells.at(k - 1);
      if (isBlank(before)) {
        k--;
        continue;
      }
      if (cells.pos(k - 1) < leaderEnd) break;
      skip = k;
      const allowed = allowBreak(cp(before), cp(cc));
      if (allowed) found = { start: cells.pos(k), end: cells.pos(k) };
      if (fits(k)) {
        if (allowed) break;
        if (!allowBefore(cp(cc)) && rules.hang) {
          // One punctuation may hang past the width; typed, it waits.
          if (k === startK) return "postpone";
          const next = cells.at(k + 1);
          if (next === undefined) return "postpone";
          if (allowBreak(cp(cc), cp(next))) {
            const at = cells.pos(k + 1);
            found = { start: at, end: at };
            break;
          }
        }
      }
    }
    if (k === 0) break;
    k--;
  }
  return found ?? "none";
}

/** The blanks of `cells` screen cells from column `from`, as `editor.insert_spaces` and the tab width make them: an indent, from column 0. */
export function indentOfCells(
  cells: number,
  tabSize: number,
  spaces: boolean,
  from = 0,
): string {
  if (spaces) return " ".repeat(cells);
  const end = from + cells;
  const tabs = Math.floor(end / tabSize) - Math.floor(from / tabSize);
  return tabs === 0
    ? " ".repeat(cells)
    : "\t".repeat(tabs) + " ".repeat(end % tabSize);
}

/** `text`'s indent written anew for the settings: as wide, whatever blanks it is of. */
export const indentAnew = (
  text: string,
  { tabSize, insertSpaces }: Pick<FormatSettings, "tabSize" | "insertSpaces">,
): string =>
  indentOfCells(cellsOf(indentOf(text), tabSize), tabSize, insertSpaces);

/** How a line is wrapped (`wrapLine`). */
export interface WrapRules extends Pick<FormatSettings, "tabSize" | "breaks"> {
  readonly width: number;
  /** Where the first line's leader ends (0: none, as for text). */
  readonly leaderEnd: number;
  /** What each new line starts with: the indent, and the leader. */
  readonly prefix: string;
  /** The new lines' prefix is a leader (their leader ends after it). */
  readonly prefixIsLeader: boolean;
  /** `editor.trailing_blank_continues_paragraph`: a broken line keeps its blanks. */
  readonly keepTrailingBlank: boolean;
}

/**
 * `line` broken until what is before `cursor` fits the width (Neovim's
 * `internal_format`, again on each new line): the lines, and where
 * `cursor` (a UTF-16 offset, after the character typed) is in the last.
 * The scan starts from the character before `cursor`.
 */
export function wrapLine(
  line: string,
  cursor: number,
  rules: WrapRules,
): { readonly lines: string[]; readonly cursor: number } {
  const lines: string[] = [];
  const typed = lastGraphemeStart(line.slice(0, cursor));
  // The line now is `head` and then `line` from `from`.
  let head = "";
  let from = 0;
  let leaderEnd = rules.leaderEnd;
  const toLine = (pos: number) => pos - head.length + from;
  for (;;) {
    const cells = new Cells(head, line, from, rules.tabSize);
    const at = cursor - from + head.length;
    if (at <= 0 || !cells.exceeds(at, rules.width)) break;
    const found = breakIn(
      cells,
      typed - from + head.length,
      leaderEnd,
      rules.width,
      rules.breaks,
    );
    if (!found) break;
    const cut = toLine(rules.keepTrailingBlank ? found.end : found.start);
    lines.push(head + line.slice(from, cut));
    from = toLine(found.end);
    head = rules.prefix;
    leaderEnd = rules.prefixIsLeader ? head.length : 0;
  }
  lines.push(head + line.slice(from));
  return { lines, cursor: cursor - from + head.length };
}

// ---- gq ----------------------------------------------------------------------------

/** Vim's default 'formatlistpat': a number, then `]` `:` `.` `)` `}` or a blank, then blanks. */
const LIST_ITEM = /^[ \t]*\d+[\]:.)}\t ][ \t]*/u;

/** A list's dash or bullet (`fb:-` `fb:•` of Neovim's default 'comments'). */
const BULLET = /^[ \t]*[-•][ \t]+/u;

/** What starts a list item in `body` (a line without its comment leader), with the blanks after it. */
function itemOf(body: string, settings: FormatSettings): string | undefined {
  const item =
    (settings.formatComments ? BULLET.exec(body) : null) ??
    (settings.numberedLists ? LIST_ITEM.exec(body) : null);
  return item?.[0];
}

/**
 * Vim's internal formatter (`gq` `gw` without a language server, Neovim's
 * `format_lines`): each paragraph is joined (`joinStep`) and broken again
 * (`wrapLine`) at `width`. A paragraph is the lines between blank ones;
 * with `formatComments` a line comment's leader is known: a line with only
 * a leader is blank, a change of leader ends a paragraph, and its lines
 * keep the first line's leader. A list item (a dash or a
 * bullet, with `formatComments`; a number, with `numberedLists`) starts a
 * paragraph, and its lines line up with its text;
 * `secondLineIndent`: the lines take the second line's indent;
 * `trailingBlank`: a line not ending in a blank ends the paragraph, and
 * broken lines keep their blank.
 */
export function formatLines(
  lines: readonly string[],
  width: number,
  settings: FormatSettings,
): string[] {
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0)
      out.push(...formatParagraph(paragraph, width, settings));
    paragraph = [];
  };
  for (const line of lines) {
    const leader = formattedLeader(line, settings);
    const body = line.slice(leader?.end ?? 0);
    if (isBlankLine(body)) {
      flush();
      out.push(line);
      continue;
    }
    const previous = paragraph[paragraph.length - 1];
    if (
      previous !== undefined &&
      (formattedLeader(previous, settings)?.token !== leader?.token ||
        (settings.trailingBlank && !isBlank(previous.at(-1))) ||
        itemOf(body, settings) !== undefined)
    )
      flush();
    paragraph.push(line);
  }
  flush();
  return out;
}

/**
 * What the lines broken off `first` start with (Neovim's `open_line` as
 * formatting calls it): its comment leader as written (`leader`, when it
 * is one), else its indent; with `editor.format_second_line_indent` the
 * indent (or the blanks after the leader) of `second`, the paragraph's
 * second line; else with `first` a list item (`itemOf`), blanks up to its
 * text.
 */
export function continuationPrefix(
  first: string,
  leader: Leader | undefined,
  settings: FormatSettings,
  second?: string,
): string {
  const { tabSize } = settings;
  const leaderEnd = leader?.end ?? 0;
  const own = leader ? first.slice(0, leader.end) : indentAnew(first, settings);
  if (settings.secondLineIndent && second !== undefined) {
    if (!leader) return indentAnew(second, settings);
    const theirs = leaderAt(second, [leader.token]);
    return (
      first.slice(0, leader.start) +
      leader.token +
      (theirs
        ? second.slice(theirs.start + theirs.token.length, theirs.end)
        : "")
    );
  }
  const item = itemOf(first.slice(leaderEnd), settings);
  if (item === undefined) return own;
  const cells = cellsOf(first.slice(0, leaderEnd + item.length), tabSize);
  return leader
    ? own + blanksTo(cells, own, tabSize)
    : indentOfCells(cells, tabSize, settings.insertSpaces);
}

function formatParagraph(
  paragraph: readonly string[],
  width: number,
  settings: FormatSettings,
): string[] {
  const { tabSize } = settings;
  // Its indent is written anew, as Neovim's.
  const first =
    indentAnew(paragraph[0], settings) + withoutIndent(paragraph[0]);
  const leader = formattedLeader(first, settings);
  const leaderEnd = leader?.end ?? 0;
  const prefix = continuationPrefix(first, leader, settings, paragraph[1]);

  // The leaders are off already: a paragraph's lines share one.
  const join: JoinRules = { ...joinRules(settings, true), tokens: [] };
  let joined = first;
  for (const next of paragraph.slice(1)) {
    const own = formattedLeader(next, settings);
    const text = next.slice(own?.end ?? 0);
    const { drop, separator } = joinStep(joined, joined, text, join);
    joined += separator + text.slice(drop);
  }
  const { lines } = wrapLine(joined, withoutTrailingBlanks(joined).length, {
    width,
    tabSize,
    breaks: settings.breaks,
    leaderEnd,
    prefix,
    prefixIsLeader: leader !== undefined,
    keepTrailingBlank: settings.trailingBlank,
  });
  return lines;
}
