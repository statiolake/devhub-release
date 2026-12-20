/**
 * vim-surround (tpope/vim-surround, with vim-repeat's `.`), built in:
 *
 * - `ys{motion}{char}` `yS{motion}{char}` are operators continuing `y`
 *   (normal mode only: in visual mode `y` must stay a key of its own), with
 *   any motion or text object and counts on both; `yss` `ySS` are them
 *   doubled. `yss` is the line from its first non-blank to its last
 *   (`count` lines), characterwise; `ySS` the lines.
 * - Visual `S{char}` `gS{char}` are operators on the selections: `S` puts a
 *   linewise selection's pair on lines of its own (indented), `gS` a
 *   characterwise one; a block gets the pair on each of its lines.
 * - `ds{target}` `cs{target}{char}` `cS{target}{char}` are actions
 *   continuing `d` and `c`. The target is `b ( )`, `B { }`, `r [ ]`,
 *   `a < >` (the count, before or after `s` or as digits after it, is the
 *   n-th pair out), `t` (a tag), `" ' \``, `/` (a C comment), any other
 *   punctuation (the nearest ones on the line either side), or `w W s p`
 *   (the text object itself: `ds` goes to its start, `cs` surrounds it as
 *   `ysi`). A blank before it (`ds (`) takes the blanks inside too. With no
 *   such pair, or an empty one, the command fails.
 *
 * The replacement `{char}`: an opening bracket (`( { [ <`) puts a blank
 * inside each side, a closing one or `b B r a` does not; `t` `T` `<` take a
 * tag typed after them up to `>` or `<CR>` (`ysiwtdiv>`; `T` starts from
 * the tag `ds` / `cs` removed last), whose attributes `cs` keeps unless it
 * ends in `>`, and which a trailing `/` makes self-closing; `p` blank lines;
 * `s` a blank before; `:` a colon before; a letter nothing; anything else
 * itself on both sides. A blank before it adds a blank inside each side
 * (`ysiw (`). `l \ f F` and custom pairs are not done (the command fails).
 *
 * The tag is typed as character arguments, not on a prompt: what `.` and a
 * macro repeat holds it, so they never ask again. Each command is one undo
 * step; at N cursors each target or pair is surrounded once (cursors inside
 * one pair find it once; a pair overlapping another one found fails there).
 */

import type {
  AfterEdits,
  ChangeContext,
  Cursor,
  EditRef,
  OperatorTarget,
  Pos,
  Range,
  TextObjectContext,
  TypedRange,
} from "../context";
import { expandtab, shiftwidth, tabstop } from "../options/indent";
import type { CharCount, TextObjectSpec } from "../registry";
import { defineAction, defineOperator, defineState } from "../registry";
import { angle, brace, bracket, paren } from "../textObjects/bracket";
import { paragraph } from "../textObjects/paragraph";
import { backtick, doubleQuote, singleQuote } from "../textObjects/quote";
import { sentenceObject } from "../textObjects/sentence";
import { tag } from "../textObjects/tag";
import { bigWord, word } from "../textObjects/word";
import { comparePos } from "../types";

// ---- the characters ---------------------------------------------------------------

/** What `ds` / `cs` removed last, for `T`'s tag. */
export const lastRemoved = defineState<string>({
  id: "surroundLastRemoved",
  scope: "engine",
  init: () => "",
});

const asksTag = (c: string | undefined) => c === "t" || c === "T" || c === "<";

/** How many of `got` the replacement takes, or more than it has when it goes on. */
function replacementNeed(got: readonly string[]): number {
  const at = got[0] === " " ? 1 : 0;
  if (got.length <= at) return at + 1;
  if (!asksTag(got[at])) return at + 1;
  const end = got.findIndex((c, i) => i > at && (c === ">" || c === "\r"));
  return end < 0 ? got.length + 1 : end + 1;
}

/** How many of `got` the target takes (`(`, `2(`, ` (`), or `undefined` while it goes on. */
function targetLength(got: readonly string[]): number | undefined {
  let s = "";
  for (let i = 0; i < got.length; i++) {
    s += got[i];
    if (s !== " " && !/^[0-9]+$/u.test(s)) return i + 1;
  }
  return undefined;
}

const targetChars: CharCount = ({ chars }) =>
  targetLength(chars) ?? chars.length + 1;

const targetAndReplacement: CharCount = ({ chars }) => {
  const n = targetLength(chars);
  return n === undefined
    ? chars.length + 1
    : n + replacementNeed(chars.slice(n));
};

const replacementChars: CharCount = ({ chars }) => replacementNeed(chars);

/** A replacement as typed: the character (with a blank first: `extraspace`) and its tag. */
interface Replacement {
  readonly char: string;
  readonly extraspace: boolean;
  readonly tag: string | undefined;
}

function replacementOf(
  ctx: ChangeContext,
  chars: readonly string[],
): Replacement {
  const extraspace = chars[0] === " " && chars.length > 1;
  const at = extraspace ? 1 : 0;
  const char = chars[at];
  if (!asksTag(char)) return { char, extraspace, tag: undefined };
  const typed = chars.slice(at + 1).filter((c) => c !== "\r");
  const offered =
    char === "T" ? (/<(.*?)>/u.exec(ctx.get(lastRemoved))?.[1] ?? "") : "";
  return { char, extraspace, tag: offered + typed.join("") };
}

// ---- what goes around (vim-surround's s:wrap) -----------------------------------

interface Delimiters {
  readonly before: string;
  readonly after: string;
  /** One more blank inside each side (`ysiw (`). */
  readonly extraspace: string;
}

const PAIRS = "b()B{}r[]a<>";

/** The pair a replacement puts around (`removed`: the pair `cs` took away, for a tag's attributes). */
function delimiters(r: Replacement, removed: string): Delimiters | undefined {
  const extraspace = r.extraspace ? " " : "";
  const c = r.char;
  const plain = (before: string, after: string) => ({
    before,
    after,
    extraspace,
  });
  if (c === " ") return plain("", "");
  if (c === "p") return plain("\n", "\n\n");
  if (c === "s") return plain(" ", "");
  if (c === ":") return plain(":", "");
  if (asksTag(c)) {
    let t = r.tag ?? "";
    if (t === "") return plain("", "");
    const keepAttributes = !t.endsWith(">");
    t = t.replace(/>*$/u, "");
    const attributes = keepAttributes
      ? (/<[^ \t\n]+([\s\S]*?)>/u.exec(removed)?.[1] ?? "")
      : "";
    if (t.endsWith("/")) return plain(`<${t.slice(0, -1)}${attributes} />`, "");
    return plain(`<${t}${attributes}>`, `</${t.replace(/ [\s\S]*$/u, "")}>`);
  }
  if (c === "l" || c === "\\" || c === "f" || c === "F") return undefined;
  const i = PAIRS.indexOf(c);
  if (i >= 0) {
    const blank = i % 3 === 1 ? " " : "";
    const base = i - (i % 3);
    return plain(PAIRS[base + 1] + blank, blank + PAIRS[base + 2]);
  }
  if (/^[A-Za-z]$/u.test(c)) return plain("", "");
  return plain(c, c);
}

interface Indent {
  readonly tabstop: number;
  readonly shiftwidth: number;
  readonly expandtab: boolean;
}

function indentOf(ctx: ChangeContext): Indent {
  return {
    tabstop: ctx.option(tabstop),
    shiftwidth: ctx.option(shiftwidth),
    expandtab: ctx.option(expandtab),
  };
}

/**
 * s:fixindent: `padding` (a tab is a `editor.indent_width`) before every non-empty
 * line, the indent in the buffer's style. Only the indent is converted.
 */
function fixIndent(text: string, padding: string, o: Indent): string {
  const sw = o.shiftwidth || o.tabstop;
  const spaces = (s: string) => s.replace(/\t/gu, " ".repeat(sw));
  const pad = spaces(padding);
  return text.replace(
    /(^|\n)([ \t]*)(?=[^\n])/gu,
    (_m, nl: string, ind: string) => {
      let i = pad + spaces(ind);
      if (!o.expandtab && o.tabstop > 0)
        i = i.replace(new RegExp(`[ \\t]{${String(o.tabstop)}}`, "gu"), "\t");
      return nl + i;
    },
  );
}

/**
 * `text` (a register's: `line` without its last line break) with the pair
 * around it. `special` (`yS` `cS` `gS`, a linewise `S`): the pair on lines
 * of its own, the text indented a `editor.indent_width`. `initspaces`: the indent
 * of the text's first line. A `line` result replaces the text's lines.
 */
function wrap(
  text: string,
  d: Delimiters,
  type: "char" | "line" | "block",
  special: boolean,
  initspaces: string,
  indent: Indent,
): string {
  let keeper = type === "line" ? text + "\n" : text;
  let before = d.before;
  let after = d.after.replace(/\n/gu, "\n" + initspaces);
  if (type === "line" || (special && type === "char")) {
    before = before.replace(/ +$/u, "");
    after = after.replace(/^ +/u, "");
    if (!after.startsWith("\n")) after = initspaces + after;
    if (!keeper.endsWith("\n") && !after.startsWith("\n")) keeper += "\n";
    else if (keeper.endsWith("\n") && after.startsWith("\n"))
      after = after.slice(1);
    if (!keeper.startsWith("\n") && !/\n[ \t]*$/u.test(before)) {
      before += "\n";
      if (special) before += "\t";
    } else if (keeper.startsWith("\n") && /\n[ \t]*$/u.test(before)) {
      keeper = keeper.slice(1);
    }
    if (type === "line" && /\n[ \t]*\n$/u.test(keeper))
      keeper = keeper.slice(0, -1);
  }
  if (type === "line") before = initspaces + before;
  const pad = /\n([ \t]*)$/u.exec(before);
  if (pad) {
    if (type === "char") keeper = initspaces + keeper;
    before = before.slice(0, before.length - pad[1].length);
    keeper = fixIndent(keeper, pad[1], indent);
  }
  if (type === "line") {
    const out = before + keeper + after;
    return out.endsWith("\n") ? out.slice(0, -1) : out;
  }
  if (type === "block") {
    const b = before.replace(/\n/gu, " ");
    const a = after.replace(/\n/gu, " ");
    return keeper
      .split("\n")
      .map((l) => b + l + a)
      .join("\n");
  }
  return before + d.extraspace + keeper + d.extraspace + after;
}

// ---- surrounding ------------------------------------------------------------------

const leadingBlanks = (s: string) => /^[ \t]*/u.exec(s)?.[0] ?? "";

function lineRange(ctx: ChangeContext, start: number, end: number): Range {
  return {
    startLineNumber: start,
    startColumn: 1,
    endLineNumber: end,
    endColumn: ctx.buffer.getLineMaxColumn(end),
  };
}

/** The cursor goes to the start of where `ref`'s text is now. */
function toStartOf(ref: EditRef) {
  return (after: AfterEdits): Pos => {
    const r = after.rangeOf(ref);
    return { lineNumber: r.startLineNumber, column: r.startColumn };
  };
}

/**
 * A target with the pair around it, and the cursor at its start. `special`:
 * the pair on lines of its own; `trim`: blanks at the end of a characterwise
 * text go after the pair (`ysw)`, vim-surround's opfunc; not a selection).
 */
function surroundTarget(
  ctx: ChangeContext,
  target: TypedRange,
  cursor: number,
  d: Delimiters,
  special: boolean,
  trim: boolean,
): void {
  const indent = indentOf(ctx);
  const buffer = ctx.buffer;
  let first: EditRef;
  if (target.type === "block") {
    const refs = target.ranges.map((range) =>
      ctx.edit(
        range,
        wrap(buffer.getValueInRange(range), d, "block", false, "", indent),
      ),
    );
    first = refs[0];
  } else if (target.type === "line") {
    const range = lineRange(ctx, target.startLine, target.endLine);
    const text = buffer.getValueInRange(range);
    first = ctx.edit(
      range,
      wrap(text, d, "line", special, leadingBlanks(text), indent),
    );
  } else {
    let text = buffer.getValueInRange(target.range);
    let append = "";
    if (trim) {
      const m = /(?<![ \t\n])[ \t]*$/u.exec(text);
      if (m) {
        append = m[0];
        text = text.slice(0, m.index);
      }
    }
    const initspaces = leadingBlanks(
      buffer.getLineContent(target.range.startLineNumber),
    );
    first = ctx.edit(
      target.range,
      wrap(text, d, "char", special, initspaces, indent) + append,
    );
  }
  ctx.placeCursor(cursor, toStartOf(first));
}

/** `yss`: the line from `^` to `g_` (`count` lines), or a blank line's blanks. */
function lineText(ctx: ChangeContext, start: number, last: number): TypedRange {
  const buffer = ctx.buffer;
  const startText = buffer.getLineContent(start);
  const lastText = buffer.getLineContent(last);
  const firstNonBlank = leadingBlanks(startText).length;
  const lastNonBlank = lastText.replace(/[ \t]+$/u, "").length;
  if (startText.trim() === "" && last === start) {
    return {
      type: "char",
      range: lineRange(ctx, start, start),
    };
  }
  return {
    type: "char",
    range: {
      startLineNumber: start,
      startColumn: firstNonBlank + 1,
      endLineNumber: last,
      endColumn: Math.max(last === start ? firstNonBlank : 0, lastNonBlank) + 1,
    },
  };
}

function surroundOperator(
  id: string,
  keys: string[],
  modes: ("normal" | "visual")[],
  special: (target: OperatorTarget) => boolean,
) {
  return defineOperator({
    id,
    keys,
    modes,
    charsAfterTarget: replacementChars,
    run(ctx, targets) {
      const d = delimiters(replacementOf(ctx, ctx.chars), "");
      if (!d) {
        ctx.fail();
        return;
      }
      for (const target of targets) {
        // `yss` is characterwise, `ySS` linewise (vim-surround's doubled maps).
        const text =
          target.doubled === true && target.type === "line" && id === "surround"
            ? lineText(ctx, target.startLine, target.endLine)
            : target;
        surroundTarget(
          ctx,
          text,
          target.cursor,
          d,
          special(target),
          target.visual !== true,
        );
      }
    },
  });
}

/** `ys{motion}{char}`, `yss{char}`. */
export const surround = surroundOperator(
  "surround",
  ["ys"],
  ["normal"],
  () => false,
);

/** `yS{motion}{char}`, `ySS{char}`: the pair on lines of its own. */
export const surroundLines = surroundOperator(
  "surroundLines",
  ["yS"],
  ["normal"],
  () => true,
);

/** Visual `S{char}`: a linewise selection's pair on lines of its own. */
export const surroundSelection = surroundOperator(
  "surroundSelection",
  ["S"],
  ["visual"],
  (t) => t.type === "line",
);

/** Visual `gS{char}`: a characterwise selection's pair on lines of its own. */
export const surroundSelectionLines = surroundOperator(
  "surroundSelectionLines",
  ["gS"],
  ["visual"],
  (t) => t.type === "char",
);

// ---- finding a pair (ds, cs) ------------------------------------------------------

interface Found {
  /** The pair and what it holds, end exclusive. */
  readonly start: Pos;
  readonly end: Pos;
  /** What stays: the text inside (without the blanks next to an opening bracket's). */
  readonly keeper: string;
  /** The pair's own text. */
  readonly removed: string;
}

const pos = (lineNumber: number, column: number): Pos => ({
  lineNumber,
  column,
});

function rangeBetween(a: Pos, b: Pos): Range {
  return {
    startLineNumber: a.lineNumber,
    startColumn: a.column,
    endLineNumber: b.lineNumber,
    endColumn: b.column,
  };
}

/** A text object's range at `cursor`, run as after an operator. */
function object(
  ctx: ChangeContext,
  entry: TextObjectSpec,
  cursor: Cursor,
  count: number,
  kind: "inner" | "around",
): TypedRange | undefined {
  const objectCtx = Object.create(ctx) as TextObjectContext;
  Object.defineProperty(objectCtx, "objectKind", { value: kind });
  return entry.run(objectCtx, cursor, count, kind);
}

function charBounds(
  ctx: ChangeContext,
  r: TypedRange | undefined,
): { start: Pos; end: Pos } | undefined {
  if (!r) return undefined;
  if (r.type === "char") {
    return {
      start: pos(r.range.startLineNumber, r.range.startColumn),
      end: pos(r.range.endLineNumber, r.range.endColumn),
    };
  }
  if (r.type === "line") {
    return {
      start: pos(r.startLine, 1),
      end: pos(r.endLine, ctx.buffer.getLineMaxColumn(r.endLine)),
    };
  }
  return undefined;
}

/** The C comment (`/* … *\/`) the cursor is in or on, within 1000 lines. */
function commentAround(
  ctx: ChangeContext,
  cur: Pos,
): { start: Pos; end: Pos } | undefined {
  const buffer = ctx.buffer;
  const col = cur.column - 1;
  let start: Pos | undefined;
  for (
    let l = cur.lineNumber;
    l >= Math.max(1, cur.lineNumber - 1000) && !start;
    l--
  ) {
    const text = buffer.getLineContent(l);
    const from =
      l === cur.lineNumber ? Math.min(col, text.length - 1) : text.length - 1;
    for (let c = from; c >= 0; c--) {
      if (text.startsWith("/*", c)) {
        start = pos(l, c + 1);
        break;
      }
      if (
        c > 0 &&
        text.startsWith("*/", c - 1) &&
        (l !== cur.lineNumber || c - 1 < col - 1)
      )
        return undefined;
    }
  }
  if (!start) return undefined;
  const lastLine = Math.min(buffer.getLineCount(), start.lineNumber + 1000);
  for (let l = start.lineNumber; l <= lastLine; l++) {
    const text = buffer.getLineContent(l);
    const e = text.indexOf("*/", l === start.lineNumber ? start.column + 1 : 0);
    if (e >= 0) {
      const end = pos(l, e + 3);
      return comparePos(end, cur) > 0 ? { start, end } : undefined;
    }
  }
  return undefined;
}

const BRACKETS: Readonly<Record<string, TextObjectSpec>> = {
  "(": paren,
  ")": paren,
  b: paren,
  "{": brace,
  "}": brace,
  B: brace,
  "[": bracket,
  "]": bracket,
  "<": angle,
  ">": angle,
};
const QUOTES: Readonly<Record<string, TextObjectSpec>> = {
  '"': doubleQuote,
  "'": singleQuote,
  "`": backtick,
};
const OBJECTS: Readonly<Record<string, TextObjectSpec>> = {
  w: word,
  W: bigWord,
  s: sentenceObject,
  p: paragraph,
};

/** A target as typed: the pair's character, the count it adds (`ds2(`), a blank first. */
interface Target {
  readonly char: string;
  readonly count: number;
  readonly blank: boolean;
  readonly length: number;
}

function targetOf(chars: readonly string[]): Target {
  const length = targetLength(chars) ?? chars.length;
  let s = chars.slice(0, length).join("");
  const digits = /^[0-9]+/u.exec(s);
  const count = digits ? Number(digits[0]) : 1;
  if (digits) s = s.slice(digits[0].length);
  const blank = s.startsWith(" ");
  if (blank) s = s.slice(1);
  const char = s === "a" ? ">" : s === "r" ? "]" : s;
  return { char, count, blank, length };
}

/** The pair `target` names around `cursor` (the `n`-th out), the text object of `w W s p`, or none. */
function findPair(
  ctx: ChangeContext,
  cursor: Cursor,
  target: Target,
  n: number,
): Found | { readonly object: TypedRange } | undefined {
  const t = target.char;
  const cur = cursor.head;
  const buffer = ctx.buffer;
  const textOf = (a: Pos, b: Pos) => buffer.getValueInRange(rangeBetween(a, b));
  if (OBJECTS[t]) {
    const range = object(ctx, OBJECTS[t], cursor, n, "inner");
    return range && { object: range };
  }
  let outer: { start: Pos; end: Pos } | undefined;
  let inner: { start: Pos; end: Pos } | undefined;
  let keeper: string | undefined;
  if (t === "/") {
    const c = commentAround(ctx, cur);
    if (c) {
      outer = c;
      inner = {
        start: pos(c.start.lineNumber, c.start.column + 2),
        end: pos(c.end.lineNumber, c.end.column - 2),
      };
      keeper = textOf(inner.start, inner.end)
        .replace(/^[ \t]/u, "")
        .replace(/[ \t]$/u, "");
    }
  } else if (QUOTES[t]) {
    inner = charBounds(ctx, object(ctx, QUOTES[t], cursor, 1, "inner"));
    if (inner) {
      outer = {
        start: pos(inner.start.lineNumber, inner.start.column - 1),
        end: pos(inner.end.lineNumber, inner.end.column + 1),
      };
    }
  } else if (t === "t") {
    outer = charBounds(ctx, object(ctx, tag, cursor, n, "around"));
    inner = charBounds(ctx, object(ctx, tag, cursor, n, "inner"));
  } else if (BRACKETS[t]) {
    const o = charBounds(ctx, object(ctx, BRACKETS[t], cursor, n, "around"));
    const i = object(ctx, BRACKETS[t], cursor, n, "inner");
    // Vim's i( is empty for `()` and for `{` + line break + `}`: left alone.
    const empty =
      i?.type === "char" &&
      i.range.startLineNumber === i.range.endLineNumber &&
      i.range.startColumn === i.range.endColumn;
    if (o && i && !empty) {
      outer = o;
      inner = {
        start: pos(o.start.lineNumber, o.start.column + 1),
        end: pos(o.end.lineNumber, o.end.column - 1),
      };
    }
  } else if (/^[!-/:-@[-`{-~]$/u.test(t)) {
    // Between the nearest ones either side on the line (`T{char}`, `dt{char}`).
    const text = buffer.getLineContent(cur.lineNumber);
    const col = cur.column - 1;
    const left = col > 0 ? text.lastIndexOf(t, col - 1) : -1;
    let s = left >= 0 ? left + 1 : col;
    if (text[s] === t) s++;
    const open = s > 0 ? text.lastIndexOf(t, s - 1) : -1;
    const close = text.indexOf(t, s + 1);
    if (open >= 0 && close > s) {
      outer = {
        start: pos(cur.lineNumber, open + 1),
        end: pos(cur.lineNumber, close + 2),
      };
      inner = {
        start: pos(cur.lineNumber, s + 1),
        end: pos(cur.lineNumber, close + 1),
      };
    }
  }
  if (!outer || !inner) return undefined;
  keeper ??= textOf(inner.start, inner.end);
  if (keeper === "") return undefined;
  if (target.blank || "[({<".includes(t))
    keeper = keeper.replace(/^[ \t]+/u, "").replace(/[ \t]+$/u, "");
  const removed =
    t === "/"
      ? "/**/"
      : textOf(outer.start, inner.start) + textOf(inner.end, outer.end);
  return { start: outer.start, end: outer.end, keeper, removed };
}

/**
 * The pair at every cursor: each found once (cursors inside one pair), none
 * where it overlaps one found already. `objects`: the cursors on `w W s p`.
 */
function pairsAt(
  ctx: ChangeContext,
  target: Target,
  count: number,
): {
  pairs: { found: Found; cursor: number }[];
  objects: { object: TypedRange; cursor: number }[];
} {
  const n = count * target.count;
  const pairs: { found: Found; cursor: number }[] = [];
  const objects: { object: TypedRange; cursor: number }[] = [];
  ctx.cursors.cursors.forEach((cursor, i) => {
    const f = findPair(ctx, cursor, target, n);
    if (!f) return;
    if ("object" in f) {
      objects.push({ object: f.object, cursor: i });
      return;
    }
    const clash = pairs.some(
      (p) =>
        comparePos(f.start, p.found.end) < 0 &&
        comparePos(p.found.start, f.end) < 0,
    );
    if (!clash) pairs.push({ found: f, cursor: i });
  });
  return { pairs, objects };
}

/** `ds{target}`: the pair goes, what it held stays; the lines it was alone on go too. */
export const deleteSurround = defineAction({
  id: "deleteSurround",
  title: "囲みを削除",
  english: "Delete Surrounding",
  keys: ["ds"],
  chars: targetChars,
  repeatable: true,
  run(ctx, count) {
    const target = targetOf(ctx.chars);
    const { pairs, objects } = pairsAt(ctx, target, count);
    if (pairs.length === 0 && objects.length === 0) {
      ctx.fail();
      return;
    }
    // `dsw` `dss` `dsp`: nothing goes; the cursor goes to the object.
    for (const { object: o, cursor } of objects) {
      const b = charBounds(ctx, o);
      if (b) ctx.placeCursor(cursor, b.start);
    }
    for (const { found, cursor } of pairs) {
      let { start, end } = found;
      let text = found.keeper;
      if (text.includes("\n")) {
        const head = ctx.buffer
          .getLineContent(start.lineNumber)
          .slice(0, start.column - 1);
        const tail = ctx.buffer
          .getLineContent(end.lineNumber)
          .slice(end.column - 1);
        if (text.startsWith("\n")) {
          if (head.trim() === "") {
            start = pos(start.lineNumber, 1);
            text = text.slice(1);
          } else {
            start = pos(
              start.lineNumber,
              head.replace(/[ \t]+$/u, "").length + 1,
            );
          }
        }
        if (/\n[ \t]*$/u.test(text) && tail.trim() === "") {
          text = text.replace(/\n[ \t]*$/u, "");
          end = pos(
            end.lineNumber,
            ctx.buffer.getLineMaxColumn(end.lineNumber),
          );
        }
      }
      const ref = ctx.edit(rangeBetween(start, end), text);
      // What was inside starts on the next line: the cursor goes there.
      const nextLine = text.startsWith("\n");
      ctx.placeCursor(cursor, (after) => {
        const r = after.rangeOf(ref);
        if (!nextLine) return pos(r.startLineNumber, r.startColumn);
        const line = r.startLineNumber + 1;
        return pos(
          line,
          leadingBlanks(after.buffer.getLineContent(line)).length + 1,
        );
      });
    }
    if (pairs.length > 0) ctx.set(lastRemoved, pairs[0].found.removed);
  },
});

function changeSurroundAction(
  id: string,
  keys: string[],
  special: boolean,
  title: string,
  english: string,
) {
  return defineAction({
    id,
    title,
    english,
    keys,
    chars: targetAndReplacement,
    repeatable: true,
    run(ctx, count) {
      const target = targetOf(ctx.chars);
      const replacement = replacementOf(ctx, ctx.chars.slice(target.length));
      const { pairs, objects } = pairsAt(ctx, target, count);
      if (pairs.length === 0 && objects.length === 0) {
        ctx.fail();
        return;
      }
      // `csw(` is `ysiw(`: nothing goes, the object is surrounded.
      if (objects.length > 0) {
        const d = delimiters(replacement, "");
        if (!d) {
          ctx.fail();
          return;
        }
        for (const { object: o, cursor } of objects)
          surroundTarget(ctx, o, cursor, d, special, false);
      }
      const indent = indentOf(ctx);
      for (const { found, cursor } of pairs) {
        const d = delimiters(replacement, found.removed);
        if (!d) {
          ctx.fail();
          return;
        }
        const k = found.keeper;
        // Several lines: no blank next to a line break (`cs{(` keeps the lines).
        const multi = k.includes("\n") && !special;
        const lead = multi && k.startsWith("\n");
        const trail = multi && /\n[ \t]*$/u.test(k);
        const dd: Delimiters = multi
          ? {
              before: lead ? d.before.replace(/ +$/u, "") : d.before,
              after: trail ? d.after.replace(/^ +/u, "") : d.after,
              extraspace: "",
            }
          : d;
        const initspaces = leadingBlanks(
          ctx.buffer.getLineContent(found.start.lineNumber),
        );
        const ref = ctx.edit(
          rangeBetween(found.start, found.end),
          wrap(k, dd, "char", special, initspaces, indent),
        );
        ctx.placeCursor(cursor, toStartOf(ref));
      }
      if (pairs.length > 0) ctx.set(lastRemoved, pairs[0].found.removed);
    },
  });
}

/** `cs{target}{char}`: the pair for another one. */
export const changeSurround = changeSurroundAction(
  "changeSurround",
  ["cs"],
  false,
  "囲みを別の囲みに変える",
  "Change Surrounding",
);

/** `cS{target}{char}`: the new pair on lines of its own, the text indented. */
export const changeSurroundLines = changeSurroundAction(
  "changeSurroundLines",
  ["cS"],
  true,
  "囲みを別の囲みに変え、中身を別の行に置く",
  "Change Surrounding onto Own Lines",
);
