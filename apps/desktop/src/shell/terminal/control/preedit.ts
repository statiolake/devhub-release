/**
 * A terminal pane's IME: where its preedit is drawn and where the hidden
 * textarea — whose caret the IME opens its candidates at — is put.
 *
 * The rule of what is shown and what is sent is the Neovim editor's
 * (`neovim/ime.ts`); what is the terminal's own is the anchor. The cursor
 * the page knows is the one the program last drew, and a commit moves it
 * only once the program has echoed the text back through tmux and the
 * frame reached the page. A Japanese IME commits by itself: with a
 * conversion left unconfirmed, the next key ends that composition
 * (`compositionend`, its text sent) and starts the next one in the same
 * tick, long before the echo. Anchored on the cursor then, the new preedit
 * sat where the committed text began, over it, and stayed there: the
 * anchor was taken once, at the composition's first update.
 *
 * So the anchor is predicted: each commit moves it on by the cells its
 * text takes (`preeditLayout`, a wide character on two, wrapping at the
 * pane's edge as the pane will), from the last prediction while earlier
 * ones are still unechoed. The cursor the page sees then reconciles it
 * (`cursorSeen`): one that has reached a predicted end confirms it, one
 * between the commit's start and its predicted end is an echo still on its
 * way (never a reason to go back), and one anywhere else is the program's
 * word and is taken. A prediction nothing confirms is dropped after
 * `PREDICTION_TTL_MS`. Every move of the cursor while composing moves the
 * preedit and the textarea with it.
 */

import {
  IDLE,
  imeStep,
  preeditLayout,
  type ImeEvent,
  type ImeState,
} from "../../neovim/ime";
import { placeImeTextarea, PREDICTION_TTL_MS } from "../../neovim/imeTextarea";

/** A cursor in a pane: its cell, the pane's place and size, in cells. */
export interface CursorCell {
  /** The pane's tmux id (`-1` for a popup). */
  readonly pane: number;
  readonly x: number;
  readonly y: number;
  /** The pane's first cell in the window. */
  readonly originX: number;
  readonly originY: number;
  readonly cols: number;
  readonly rows: number;
}

interface Pending {
  readonly text: string;
  /** Where the cursor will be once the program has echoed it. */
  readonly end: CursorCell;
}

export interface PreeditAnchor {
  /** The cursor last seen. */
  readonly real: CursorCell | undefined;
  /** Commits sent, not yet seen echoed, in order. */
  readonly pending: readonly Pending[];
  /** Where the first of them began: the cursor when it was sent. */
  readonly from?: CursorCell;
  /** When the last of them was sent. */
  readonly since: number;
}

export const NO_ANCHOR: PreeditAnchor = {
  real: undefined,
  pending: [],
  since: 0,
};

/** A prediction no cursor confirmed: the program did not echo it as text. */
export { PREDICTION_TTL_MS };

/** Where the preedit goes: after every commit still on its way. */
export function anchorCell(anchor: PreeditAnchor): CursorCell | undefined {
  return anchor.pending.at(-1)?.end ?? anchor.real;
}

/** The cursor after `text` is written at `at`, as the pane will wrap it. */
export function advance(at: CursorCell, text: string): CursorCell {
  let { x, y } = at;
  const cols = Math.max(1, at.cols);
  for (const { cells } of preeditLayout(text).chars) {
    if (x >= cols) {
      x = 0;
      y += 1;
    }
    // A wide character that does not fit on the line goes on the next.
    if (cells > 1 && x + cells > cols && x > 0) {
      x = 0;
      y += 1;
    }
    x += cells;
  }
  // The next character's cell: past the line's end is the next line's start.
  if (x >= cols) {
    x = 0;
    y += 1;
  }
  // Past the last row the pane scrolls: the cursor stays on that row.
  return { ...at, x, y: Math.min(y, Math.max(0, at.rows - 1)) };
}

/** A commit was sent: the anchor moves past it. */
export function committed(
  anchor: PreeditAnchor,
  text: string,
  now: number,
): PreeditAnchor {
  const base = anchorCell(anchor);
  if (base === undefined || text.length === 0) return anchor;
  return {
    real: anchor.real,
    pending: [...anchor.pending, { text, end: advance(base, text) }],
    from: anchor.from ?? anchor.real,
    since: now,
  };
}

const samePane = (a: CursorCell, b: CursorCell) =>
  a.pane === b.pane &&
  a.cols === b.cols &&
  a.rows === b.rows &&
  a.originX === b.originX &&
  a.originY === b.originY;
const sameCell = (a: CursorCell, b: CursorCell) =>
  samePane(a, b) && a.x === b.x && a.y === b.y;
/** Its place in reading order within its pane. */
const order = (c: CursorCell) => c.y * c.cols + c.x;

/** The cursor the program drew, as a frame brought it. */
export function cursorSeen(
  anchor: PreeditAnchor,
  real: CursorCell,
  now: number,
): PreeditAnchor {
  const settled: PreeditAnchor = { real, pending: [], since: 0 };
  const { pending, from } = anchor;
  const last = pending.at(-1);
  if (last === undefined || from === undefined) return settled;
  if (!samePane(real, last.end) || !samePane(real, from)) return settled;
  // An echo reached the end of a commit: those after it are still to come,
  // and are put after where it really ended.
  const reached = pending.findIndex((p) => sameCell(p.end, real));
  if (reached >= 0) {
    let next: PreeditAnchor = settled;
    for (const p of pending.slice(reached + 1))
      next = committed(next, p.text, anchor.since);
    return next;
  }
  // Not moved, or moved part of the way: the echo is on its way.
  const at = order(real);
  if (at >= order(from) && at < order(last.end)) {
    return now - anchor.since >= PREDICTION_TTL_MS
      ? settled
      : { ...anchor, real };
  }
  // Elsewhere: the program put it there.
  return settled;
}

/** A prediction nothing confirmed in time is dropped. */
export function expired(anchor: PreeditAnchor, now: number): PreeditAnchor {
  if (anchor.pending.length === 0) return anchor;
  return now - anchor.since >= PREDICTION_TTL_MS
    ? { real: anchor.real, pending: [], since: 0 }
    : anchor;
}

/** A key sent (Backspace, Return, an arrow): where it leaves the cursor is the program's. */
export function forgotten(anchor: PreeditAnchor): PreeditAnchor {
  return anchor.pending.length === 0
    ? anchor
    : { real: anchor.real, pending: [], since: 0 };
}

export interface PreeditSurface {
  /** The focused, hidden textarea the IME types into. */
  readonly input: HTMLTextAreaElement;
  /** The preedit's canvas, over the cells. */
  readonly canvas: HTMLCanvasElement;
  cell(): { readonly width: number; readonly height: number };
  paint(
    canvas: HTMLCanvasElement,
    layout: ReturnType<typeof preeditLayout>,
  ): void;
  /** The grid's CSS font, the textarea's (`fontOf`). */
  font(): string;
  /** The text's natural width in a font (`canvasMeasure` when left out). */
  readonly measure?: (text: string, font: string) => number | undefined;
  /** A commit, to the pane as bytes. */
  send(text: string): void;
  now(): number;
  later(run: () => void, ms: number): void;
}

/** The terminal's IME, its events in and the preedit and textarea out. */
export class TerminalPreedit {
  #ime: ImeState = IDLE;
  #anchor: PreeditAnchor = NO_ANCHOR;
  readonly #surface: PreeditSurface;

  constructor(surface: PreeditSurface) {
    this.#surface = surface;
  }

  get ime(): ImeState {
    return this.#ime;
  }

  get anchor(): PreeditAnchor {
    return this.#anchor;
  }

  /** A textarea event: what to draw, what to send. */
  event(event: ImeEvent): void {
    const surface = this.#surface;
    const step = imeStep(this.#ime, event);
    this.#ime = step.state;
    if (event.type === "compositionstart")
      this.#anchor = expired(this.#anchor, surface.now());
    if (step.commit !== undefined && step.commit.length > 0) {
      surface.send(step.commit);
      this.#anchor = committed(this.#anchor, step.commit, surface.now());
      surface.later(() => {
        const next = expired(this.#anchor, surface.now());
        if (next === this.#anchor) return;
        this.#anchor = next;
        this.place();
      }, PREDICTION_TTL_MS);
    }
    if (step.clear) surface.input.value = "";
    this.place();
  }

  /** The cursor a frame drew: the anchor follows it. */
  cursorSeen(real: CursorCell): void {
    this.#anchor = cursorSeen(this.#anchor, real, this.#surface.now());
    this.place();
  }

  /** A key went to the pane: no more predicting where its cursor goes. */
  keySent(): void {
    this.#anchor = forgotten(this.#anchor);
  }

  /**
   * The preedit at the anchor, and the textarea on it as its twin, so the
   * IME's candidates open at the clause drawn (`neovim/imeTextarea.ts`).
   * Called synchronously from every composition event: on an auto-commit
   * the next composition starts in the same task, and Chromium reports the
   * textarea's bounds after the event.
   */
  place(): void {
    const { input, canvas, cell, paint, font, measure } = this.#surface;
    const at = anchorCell(this.#anchor);
    const text = this.#ime.preedit;
    canvas.hidden = text === "";
    if (at === undefined) return;
    const { width, height } = cell();
    const left = (at.originX + at.x) * width;
    const top = (at.originY + at.y) * height;
    placeImeTextarea(input, {
      left,
      top,
      cell: { width, height },
      text,
      font: font(),
      ...(measure ? { measure } : {}),
    });
    if (text === "") return;
    paint(canvas, preeditLayout(text));
    canvas.style.left = `${String(left)}px`;
    canvas.style.top = `${String(top)}px`;
  }
}
