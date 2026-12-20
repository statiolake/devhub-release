/**
 * Word motions (`:help word-motions`): `w W b B e E ge gE`, ported from Vim's
 * `fwd_word`, `bck_word`, `end_word` and `bckend_word` (`textobject.c`), so
 * the odd places agree: an empty line is a word, `w` stops on the last
 * character of the buffer, and after an operator `w` stops at the end of the
 * line (`dw` on the last word of a line leaves the line break) and `cw` is
 * `ce`. The classes are by script (`charClassAt`): a word ends where the
 * script changes. `W B E gE` use whitespace-delimited WORDs.
 *
 * A count that runs out part-way moves as far as it went and fails, as
 * Vim's beeps with the cursor moved (`5w` two words from the end: a
 * `partial` result). After `w W e E` Vim lets the operator go on to where
 * it stopped (`dw` on the last character of the buffer deletes it); after
 * `b B ge gE` the beep cancels it. A motion that did not move at all fails.
 */

import type { MotionResult } from "../context";
import { defineMotion } from "../registry";
import {
  charClassAt,
  lastGraphemeStart,
  nextGrapheme,
  previousGrapheme,
} from "../text";
import type { Lines } from "../buffer";
import type { Cursor, Pos } from "../types";

/** Vim's cursor in a buffer: `col` is a 0-based offset and may be the line's end (Vim's NUL). */
class Walker {
  line: number;
  col: number;

  constructor(
    readonly lines: Lines,
    from: Pos,
    private readonly big: boolean,
  ) {
    this.line = from.lineNumber;
    this.col = from.column - 1;
  }

  get text(): string {
    return this.lines.getLineContent(this.line);
  }

  get pos(): Pos {
    return { lineNumber: this.line, column: this.col + 1 };
  }

  /** On an empty line. */
  get empty(): boolean {
    return this.col === 0 && this.text.length === 0;
  }

  /** The class under the cursor; 0 for a blank and at the line's end. */
  cls(): number {
    return charClassAt(this.text, this.col, this.big);
  }

  /** The tab or space under the cursor (`VIM_ISWHITE`). */
  get white(): boolean {
    const ch = this.text[this.col];
    return ch === " " || ch === "\t";
  }

  /** Vim's `inc`: 0 moved in the line, 2 onto its end, 1 to the next line, -1 at the end of the buffer. */
  inc(): number {
    const text = this.text;
    if (this.col < text.length) {
      this.col = nextGrapheme(text, this.col);
      return this.col < text.length ? 0 : 2;
    }
    if (this.line < this.lines.getLineCount()) {
      this.line++;
      this.col = 0;
      return 1;
    }
    return -1;
  }

  /** Vim's `dec`: 0 moved in the line, 1 to the end of the line above, -1 at the start of the buffer. */
  dec(): number {
    if (this.col > 0) {
      this.col = previousGrapheme(this.text, this.col);
      return 0;
    }
    if (this.line > 1) {
      this.line--;
      this.col = this.text.length;
      return 1;
    }
    return -1;
  }

  /** Move over the characters of class `cls`; whether the buffer's edge stopped it. */
  skip(cls: number, forward: boolean): boolean {
    while (this.cls() === cls) {
      if ((forward ? this.inc() : this.dec()) === -1) return true;
    }
    return false;
  }
}

/** `fwd_word`: `eol` stops at the end of the line the last word is on (an operator is pending). */
function forward(w: Walker, count: number, eol: boolean): boolean {
  for (let left = count; left > 0; left--) {
    const last = left === 1;
    const sclass = w.cls();
    const lastLine = w.line === w.lines.getLineCount();
    const i = w.inc();
    if (i === -1 || (i >= 1 && lastLine)) return false;
    if (i >= 1 && eol && last) return true;
    if (sclass !== 0) {
      while (w.cls() === sclass) {
        const j = w.inc();
        if (j === -1 || (j >= 1 && eol && last)) return true;
      }
    }
    while (w.cls() === 0) {
      if (w.empty) break;
      const j = w.inc();
      if (j === -1 || (j >= 1 && eol && last)) return true;
    }
  }
  return true;
}

/** `end_word`: `stop` stays where it is when already on a word's last character (`cw`). */
function wordEnd(w: Walker, count: number, stop: boolean): boolean {
  for (let left = count; left > 0; left--) {
    const sclass = w.cls();
    if (w.inc() === -1) return false;
    if (w.cls() === sclass && sclass !== 0) {
      if (w.skip(sclass, true)) return false;
    } else if (!stop || sclass === 0) {
      while (w.cls() === 0) {
        if (w.inc() === -1) return false;
      }
      if (w.skip(w.cls(), true)) return false;
    }
    w.dec();
    stop = false;
  }
  return true;
}

/** `bck_word`. */
function backward(w: Walker, count: number): boolean {
  for (let left = count; left > 0; left--) {
    if (w.dec() === -1) return false;
    let finished = false;
    while (w.cls() === 0) {
      if (w.empty) {
        finished = true;
        break;
      }
      if (w.dec() === -1) return true;
    }
    if (!finished) {
      if (w.skip(w.cls(), false)) return true;
      w.inc();
    }
  }
  return true;
}

/** `bckend_word`. */
function backwardEnd(w: Walker, count: number): boolean {
  for (let left = count; left > 0; left--) {
    const sclass = w.cls();
    if (w.dec() === -1) return false;
    if (sclass !== 0) {
      while (w.cls() === sclass) {
        if (w.dec() === -1) return true;
      }
    }
    while (w.cls() === 0) {
      if (w.empty) break;
      if (w.dec() === -1) return true;
    }
  }
  return true;
}

/** Where a walk that stopped at `w` leaves an operator or a move, or `undefined` for a failure. */
function result(
  ctx: { readonly operator: string | undefined },
  from: Pos,
  w: Walker,
  ok: boolean,
  type: "exclusive" | "inclusive",
  operatorGoesOn: boolean,
): Pos | MotionResult | undefined {
  let pos = w.pos;
  const moved =
    pos.lineNumber !== from.lineNumber || pos.column !== from.column;
  if (!ok && !moved) return undefined;
  if (type === "inclusive" && w.col > 0 && w.col >= w.text.length) {
    // not on the line's end: an inclusive motion ends on a character (`adjust_cursor`)
    pos = { lineNumber: w.line, column: lastGraphemeStart(w.text) + 1 };
  }
  if (!ok && !(ctx.operator && operatorGoesOn)) {
    return { pos, type, partial: true };
  }
  return { pos, type };
}

function walker(
  ctx: { readonly buffer: Lines },
  cursor: Cursor,
  big: boolean,
): Walker {
  return new Walker(ctx.buffer, cursor.head, big);
}

function forwardMotion(id: string, keys: readonly string[], big: boolean) {
  return defineMotion({
    id,
    keys,
    type: "exclusive",
    run(ctx, cursor, count) {
      const w = walker(ctx, cursor, big);
      // `cw` on a word is `ce` that stays on a one-character word; on a
      // blank it is `dw`. (Vim's 'cpoptions' has no `w`.)
      if (ctx.operator === "change" && w.text[w.col] && !w.white) {
        const ok = wordEnd(w, count, true);
        return result(ctx, cursor.head, w, ok, "inclusive", true);
      }
      const ok = forward(w, count, ctx.operator !== undefined);
      return result(ctx, cursor.head, w, ok, "exclusive", true);
    },
  });
}

function endMotion(id: string, key: string, big: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "inclusive",
    run(ctx, cursor, count) {
      const w = walker(ctx, cursor, big);
      const ok = wordEnd(w, count, false);
      return result(ctx, cursor.head, w, ok, "inclusive", true);
    },
  });
}

function backwardMotion(id: string, keys: readonly string[], big: boolean) {
  return defineMotion({
    id,
    keys,
    type: "exclusive",
    run(ctx, cursor, count) {
      const w = walker(ctx, cursor, big);
      const ok = backward(w, count);
      return result(ctx, cursor.head, w, ok, "exclusive", false);
    },
  });
}

function backwardEndMotion(id: string, key: string, big: boolean) {
  return defineMotion({
    id,
    keys: [key],
    type: "inclusive",
    run(ctx, cursor, count) {
      const w = walker(ctx, cursor, big);
      const ok = backwardEnd(w, count);
      return result(ctx, cursor.head, w, ok, "inclusive", false);
    },
  });
}

export const wordForward = forwardMotion(
  "wordForward",
  ["w", "<S-Right>"],
  false,
);
export const wordForwardBig = forwardMotion(
  "wordForwardBig",
  ["W", "<C-Right>", "<M-Right>"],
  true,
);
export const wordBackward = backwardMotion(
  "wordBackward",
  ["b", "<S-Left>"],
  false,
);
export const wordBackwardBig = backwardMotion(
  "wordBackwardBig",
  ["B", "<C-Left>", "<M-Left>"],
  true,
);
export const wordEndForward = endMotion("wordEndForward", "e", false);
export const wordEndForwardBig = endMotion("wordEndForwardBig", "E", true);
export const wordEndBackward = backwardEndMotion(
  "wordEndBackward",
  "ge",
  false,
);
export const wordEndBackwardBig = backwardEndMotion(
  "wordEndBackwardBig",
  "gE",
  true,
);
