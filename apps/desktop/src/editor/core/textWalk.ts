/**
 * Vim's walk through a text (`inc`, `dec` and what they are used by) and its
 * `findsent`, step by step, so the odd cases (a sentence ending in `.)"`, an
 * empty line, the last line) come out as they do there: for the motions
 * `w` (`motions/word.ts`) and `( ) { } [[ ]]` (`motions/block.ts`), and the
 * sentence and paragraph objects. A sentence ends at `.` `!` or `?`, any closing
 * `)]"'`, and then a blank or the end of a line; a line that starts a
 * paragraph is a boundary. The nroff macros that start a paragraph or a
 * section are Vim's defaults for 'paragraphs' and 'sections' (neither option
 * exists here).
 */

import type { Lines } from "./buffer";
import { isBlank, nextGrapheme, previousGrapheme } from "./text";

/** A position as Vim's `pos_T`: a 1-based line and a 0-based offset, which may be the line's end (its NUL). */
export interface At {
  line: number;
  col: number;
}

/** Vim's `inc()`: -1 at the end of the buffer, 1 onto the next line, 2 onto a line's end, else 0. */
export function inc(lines: Lines, p: At): number {
  const t = lines.getLineContent(p.line);
  if (p.col < t.length) {
    p.col = nextGrapheme(t, p.col);
    return p.col < t.length ? 0 : 2;
  }
  if (p.line < lines.getLineCount()) {
    p.line++;
    p.col = 0;
    return 1;
  }
  return -1;
}

/** Vim's `dec()`: -1 at the start of the buffer, 1 to the end of the line above, else 0. */
export function dec(lines: Lines, p: At): number {
  if (p.col > 0) {
    p.col = previousGrapheme(lines.getLineContent(p.line), p.col);
    return 0;
  }
  if (p.line > 1) {
    p.line--;
    p.col = lines.getLineContent(p.line).length;
    return 1;
  }
  return -1;
}

/** Vim's default 'paragraphs' and 'sections'. */
const PARAGRAPH_MACROS = "IPLPPPQPP TPHPLIPpLpItpplpipbp";
const SECTION_MACROS = "SHNHH HUnhsh";

const END_PUNCT = ".!?";
const CLOSERS = ")]\"'";

export class TextWalk {
  constructor(private readonly lines: Lines) {}

  get last(): number {
    return this.lines.getLineCount();
  }

  line(n: number): string {
    return this.lines.getLineContent(n);
  }

  /** The character at `p`, or "" at a line's end (Vim's NUL). */
  at(p: At): string {
    const t = this.line(p.line);
    return p.col < t.length ? t.slice(p.col, nextGrapheme(t, p.col)) : "";
  }

  inc(p: At): number {
    return inc(this.lines, p);
  }

  dec(p: At): number {
    return dec(this.lines, p);
  }

  /** `incl()`: as `inc`, skipping a line's end. */
  incl(p: At): number {
    let r = this.inc(p);
    if (r >= 1 && p.col > 0) r = this.inc(p);
    return r;
  }

  /** `decl()`. */
  decl(p: At): number {
    let r = this.dec(p);
    if (r === 1 && p.col > 0) r = this.dec(p);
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
  startsParagraph(l: number, para = "", both = false): boolean {
    const text = this.line(l);
    const s = text[0] ?? "";
    if (s === para || s === "\f" || (both && s === "}")) return true;
    return (
      s === "." &&
      (this.inMacro(SECTION_MACROS, text.slice(1)) ||
        (para === "" && this.inMacro(PARAGRAPH_MACROS, text.slice(1))))
    );
  }
}

function inSet(set: string, c: string): boolean {
  return c.length > 0 && set.includes(c);
}

/** Vim's `findsent`: where `count` sentences forward or backward from `from` lead, or `undefined` where it fails. */
export function findSentence(
  t: TextWalk,
  dir: 1 | -1,
  count: number,
  from: At,
): At | undefined {
  const pos = { ...from };
  const step = (p: At) => (dir === 1 ? t.incl(p) : t.decl(p));
  let noskip = false;
  while (count-- > 0) {
    let found = false;
    if (t.at(pos) === "") {
      // On an empty line: skip up to a non-empty one.
      do {
        if (step(pos) === -1) break;
      } while (t.at(pos) === "");
      if (dir === 1) found = true;
    } else if (dir === 1 && pos.col === 0 && t.startsParagraph(pos.line)) {
      if (pos.line === t.last) return undefined;
      pos.line++;
      found = true;
    } else if (dir === -1) {
      t.decl(pos);
    }

    if (!found) {
      // Go back to the previous non-white non-punctuation character.
      let foundDot = false;
      for (;;) {
        const c = t.at(pos);
        if (!isBlank(c) && !inSet(`${END_PUNCT}${CLOSERS}`, c)) break;
        const tpos = { ...pos };
        if (
          t.decl(tpos) === -1 ||
          (t.line(tpos.line).length === 0 && dir === 1)
        )
          break;
        if (foundDot) break;
        if (inSet(END_PUNCT, c)) foundDot = true;
        if (inSet(CLOSERS, c) && !inSet(`${END_PUNCT}${CLOSERS}`, t.at(tpos)))
          break;
        t.decl(pos);
      }

      const startLine = pos.line;
      for (;;) {
        // Find the end of the sentence.
        const c = t.at(pos);
        if (c === "" || (pos.col === 0 && t.startsParagraph(pos.line))) {
          if (dir === -1 && pos.line !== startLine) pos.line++;
          break;
        }
        if (inSet(END_PUNCT, c)) {
          const tpos = { ...pos };
          let r: number;
          do {
            r = t.inc(tpos);
            if (r === -1) break;
          } while (inSet(CLOSERS, t.at(tpos)));
          const next = r === -1 ? undefined : t.at(tpos);
          if (r === -1 || next === "" || isBlank(next ?? "")) {
            pos.line = tpos.line;
            pos.col = tpos.col;
            if (t.at(pos) === "") t.inc(pos);
            break;
          }
        }
        if (step(pos) === -1) {
          if (count > 0) return undefined;
          noskip = true;
          break;
        }
      }
    }

    // Skip white space.
    while (!noskip && isBlank(t.at(pos))) if (t.incl(pos) === -1) break;
  }
  return pos;
}
