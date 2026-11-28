/**
 * Sentences, paragraphs and sections (`:help (`, `{`, `[[`): `( )` move by
 * sentence, `{ }` by paragraph (a line with no characters), `[[ ]] [] ][`
 * by section (a line starting with `{` or `}`). These follow Vim's
 * `findsent` and `findpar` step by step, `incl`/`decl` included, so the
 * odd cases (a sentence ending in `.)"`, an empty line, the last line)
 * come out as they do there. The nroff macros that also start a paragraph
 * or section are Vim's defaults for 'paragraphs' and 'sections' (neither
 * option exists here). Every cursor moves by itself.
 */

import type { MotionContext, MotionResult } from "../context";
import { defineMotion } from "../registry";
import { lastGraphemeStart, nextGrapheme, previousGrapheme } from "../text";
import type { Cursor, Pos } from "../types";

/** Vim's default 'paragraphs' and 'sections'. */
const PARAGRAPH_MACROS = "IPLPPPQPP TPHPLIPpLpItpplpipbp";
const SECTION_MACROS = "SHNHH HUnhsh";

/** A position with a 0-based offset in the line; the offset may be the line's length (Vim's NUL). */
interface At {
  l: number;
  c: number;
}

class Walker {
  constructor(private readonly ctx: MotionContext) {}

  get lineCount(): number {
    return this.ctx.buffer.getLineCount();
  }

  line(l: number): string {
    return this.ctx.buffer.getLineContent(l);
  }

  /** The character at `p`, or "" at the end of a line. */
  at(p: At): string {
    return this.line(p.l)[p.c] ?? "";
  }

  /** Vim's `inc`: 0 moved, 1 moved to the next line, 2 moved onto the end of the line, -1 at the end. */
  inc(p: At): number {
    const text = this.line(p.l);
    if (p.c < text.length) {
      p.c = nextGrapheme(text, p.c);
      return p.c < text.length ? 0 : 2;
    }
    if (p.l < this.lineCount) {
      p.l++;
      p.c = 0;
      return 1;
    }
    return -1;
  }

  /** Vim's `dec`: 0 moved, 1 moved to the previous line's end, -1 at the start. */
  dec(p: At): number {
    if (p.c > 0) {
      p.c = previousGrapheme(this.line(p.l), p.c);
      return 0;
    }
    if (p.l > 1) {
      p.l--;
      p.c = this.line(p.l).length;
      return 1;
    }
    return -1;
  }

  /** `inc`, skipping the end of a line. */
  incl(p: At): number {
    let r = this.inc(p);
    if (r >= 1 && p.c > 0) r = this.inc(p);
    return r;
  }

  /** `dec`, skipping the end of a line. */
  decl(p: At): number {
    let r = this.dec(p);
    if (r === 1 && p.c > 0) r = this.dec(p);
    return r;
  }

  /** Vim's `inmacro`: `s` (the text after a `.`) starts a macro of `opt`. */
  private inMacro(opt: string, s: string): boolean {
    const s0 = s[0] ?? "";
    const s1 = s[1] ?? "";
    for (let i = 0; i < opt.length; i += 2) {
      const m0 = opt[i];
      const m1 = opt[i + 1] ?? "";
      if (
        (m0 === s0 || (m0 === " " && (s0 === "" || s0 === " "))) &&
        (m1 === s1 ||
          ((m1 === "" || m1 === " ") && (s0 === "" || s1 === "" || s1 === " ")))
      )
        return true;
    }
    return false;
  }

  /** Vim's `startPS`: the line starts a paragraph (`para` "") or a section (`{` or `}`). */
  startsParagraph(l: number, para: string, both: boolean): boolean {
    const text = this.line(l);
    const s = text[0] ?? "";
    if (s === para || s === "\f" || (both && s === "}")) return true;
    return (
      s === "." &&
      (this.inMacro(SECTION_MACROS, text.slice(1)) ||
        (para === "" && this.inMacro(PARAGRAPH_MACROS, text.slice(1))))
    );
  }

  empty(l: number): boolean {
    return this.line(l) === "";
  }
}

const SENTENCE_END = ".!?";
const SENTENCE_CLOSE = ")]\"'";

/** Vim's `findsent`: where `count` sentences on (or back) is, or `undefined`. */
function findSentence(
  ctx: MotionContext,
  from: Pos,
  forward: boolean,
  count: number,
): At | undefined {
  const w = new Walker(ctx);
  const pos: At = { l: from.lineNumber, c: from.column - 1 };
  const step = (p: At) => (forward ? w.incl(p) : w.decl(p));
  const white = (c: string) => c === " " || c === "\t";
  let noskip = false;

  while (count--) {
    let found = false;
    if (w.at(pos) === "") {
      // on an empty line (or past the end): skip to a non-empty one
      do {
        if (step(pos) === -1) break;
      } while (w.at(pos) === "");
      if (forward) found = true;
    } else if (forward && pos.c === 0 && w.startsParagraph(pos.l, "", false)) {
      if (pos.l === w.lineCount) return undefined;
      pos.l++;
      found = true;
    } else if (!forward) {
      w.decl(pos);
    }

    if (!found) {
      // go back to the previous non-white non-punctuation character
      let foundDot = false;
      for (;;) {
        const c = w.at(pos);
        if (
          !(
            white(c) ||
            (c !== "" && (SENTENCE_END + SENTENCE_CLOSE).includes(c))
          )
        )
          break;
        const t = { ...pos };
        if (w.decl(t) === -1 || (w.empty(t.l) && forward)) break;
        if (foundDot) break;
        if (c !== "" && SENTENCE_END.includes(c)) foundDot = true;
        const tc = w.at(t);
        if (
          c !== "" &&
          SENTENCE_CLOSE.includes(c) &&
          !(tc !== "" && (SENTENCE_END + SENTENCE_CLOSE).includes(tc))
        )
          break;
        w.decl(pos);
      }

      const startLine = pos.l;
      for (;;) {
        const c = w.at(pos);
        if (c === "" || (pos.c === 0 && w.startsParagraph(pos.l, "", false))) {
          if (!forward && pos.l !== startLine) pos.l++;
          break;
        }
        if (SENTENCE_END.includes(c)) {
          const t = { ...pos };
          let r: number;
          do {
            r = w.inc(t);
          } while (
            r !== -1 &&
            w.at(t) !== "" &&
            SENTENCE_CLOSE.includes(w.at(t))
          );
          const after = w.at(t);
          if (r === -1 || after === " " || after === "\t" || after === "") {
            pos.l = t.l;
            pos.c = t.c;
            if (w.at(pos) === "") w.inc(pos);
            break;
          }
        }
        if (step(pos) === -1) {
          if (count) return undefined;
          noskip = true;
          break;
        }
      }
    }

    // skip white space
    while (!noskip && white(w.at(pos))) if (w.incl(pos) === -1) break;
  }
  return pos;
}

interface Paragraph {
  readonly line: number;
  /** Ended on the last character of the last line: the motion includes it. */
  readonly inclusive: boolean;
  readonly col: number;
}

/**
 * Vim's `findpar`: the line `count` paragraphs (or sections, by `what`:
 * "" for paragraphs, `{` or `}`) on; `both` also stops at a `}` line.
 */
function findParagraph(
  ctx: MotionContext,
  fromLine: number,
  forward: boolean,
  count: number,
  what: string,
  both: boolean,
): Paragraph | undefined {
  const w = new Walker(ctx);
  const dir = forward ? 1 : -1;
  let curr = fromLine;
  while (count--) {
    let didSkip = false;
    for (let first = true; ; first = false) {
      if (!w.empty(curr)) didSkip = true;
      if (!first && didSkip && w.startsParagraph(curr, what, both)) break;
      curr += dir;
      if (curr < 1 || curr > w.lineCount) {
        if (count) return undefined;
        curr -= dir;
        break;
      }
    }
    if (both && w.line(curr)[0] === "}") curr = Math.min(curr + 1, w.lineCount);
  }
  if (curr === w.lineCount && what !== "}" && forward) {
    const text = w.line(curr);
    if (text.length > 0)
      return { line: curr, col: lastGraphemeStart(text), inclusive: true };
  }
  return { line: curr, col: 0, inclusive: false };
}

/** The column of the first non-blank, kept on a character. */
function firstNonBlank(text: string): number {
  const i = text.search(/[^ \t]/);
  return i < 0 ? lastGraphemeStart(text) : i;
}

function sentence(forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): Pos | undefined => {
    const at = findSentence(ctx, cursor.head, forward, count);
    if (!at) return undefined;
    const len = ctx.buffer.getLineContent(at.l).length;
    // only an operator may reach the end of a line (`d)` at the last sentence)
    const c =
      ctx.operator === undefined && at.c >= len && len > 0
        ? lastGraphemeStart(ctx.buffer.getLineContent(at.l))
        : at.c;
    return { lineNumber: at.l, column: c + 1 };
  };
}

export const sentenceBackward = defineMotion({
  id: "sentenceBackward",
  numbered: true,
  keys: ["("],
  type: "exclusive",
  jump: true,
  run: sentence(false),
});

export const sentenceForward = defineMotion({
  id: "sentenceForward",
  numbered: true,
  keys: [")"],
  type: "exclusive",
  jump: true,
  run: sentence(true),
});

function paragraph(forward: boolean) {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): MotionResult | undefined => {
    const r = findParagraph(
      ctx,
      cursor.head.lineNumber,
      forward,
      count,
      "",
      false,
    );
    if (!r) return undefined;
    return {
      pos: { lineNumber: r.line, column: r.col + 1 },
      type: r.inclusive ? "inclusive" : "exclusive",
    };
  };
}

export const paragraphBackward = defineMotion({
  id: "paragraphBackward",
  numbered: true,
  keys: ["{"],
  type: "exclusive",
  jump: true,
  run: paragraph(false),
});

export const paragraphForward = defineMotion({
  id: "paragraphForward",
  numbered: true,
  keys: ["}"],
  type: "exclusive",
  jump: true,
  run: paragraph(true),
});

function section(forward: boolean, what: "{" | "}") {
  return (
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): MotionResult | undefined => {
    // as in Vim, `]]` after an operator also stops at a `}` line
    const both = ctx.operator !== undefined && forward && what === "{";
    const r = findParagraph(
      ctx,
      cursor.head.lineNumber,
      forward,
      count,
      what,
      both,
    );
    if (!r) return undefined;
    const col =
      ctx.operator === undefined
        ? firstNonBlank(ctx.buffer.getLineContent(r.line))
        : r.col;
    return {
      pos: { lineNumber: r.line, column: col + 1 },
      type: r.inclusive ? "inclusive" : "exclusive",
    };
  };
}

export const sectionForward = defineMotion({
  id: "sectionForward",
  keys: ["]]"],
  type: "exclusive",
  jump: true,
  run: section(true, "{"),
});

export const sectionBackward = defineMotion({
  id: "sectionBackward",
  keys: ["[["],
  type: "exclusive",
  jump: true,
  run: section(false, "{"),
});

export const sectionEndForward = defineMotion({
  id: "sectionEndForward",
  keys: ["]["],
  type: "exclusive",
  jump: true,
  run: section(true, "}"),
});

export const sectionEndBackward = defineMotion({
  id: "sectionEndBackward",
  keys: ["[]"],
  type: "exclusive",
  jump: true,
  run: section(false, "}"),
});
