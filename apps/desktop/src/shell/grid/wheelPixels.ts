/**
 * The wheel over the terminal's own history, in pixels (docs/terminal-mode.md,
 * "The wheel"; docs/motion.md, "Scrolling"): where the view goes to rest,
 * a row or between two, and the whole lines the engine's view is asked to
 * move so that the rows the display shows are drawn.
 *
 * - **A trackpad** (fine pixel deltas, its momentum as the OS sends it) is
 *   followed to the pixel: the display is where the fingers put it, and
 *   rests wherever they, or the momentum, stop.
 * - **A mouse's notch** (lines, pages, or a delta of a notch's size) moves
 *   at least a row, by its own pixels, and glides there (`scrollGlide.ts`);
 *   it too rests where its pixels end, not on a row.
 *
 * The engine scrolls by whole rows (`VtPane.scroll`) and draws the rows of
 * its screen and up to `BELOW_ROWS` under it (`VtFrame.below`); the page's
 * grid holds them all. The engine's view is kept so that the display's top
 * is within those rows with a row to spare the way it goes: going down the
 * display is at most a row below the engine's top, going up at least a row
 * below it, so the row it reaches next is drawn before it gets there.
 *
 * Pure and unit-tested; the terminal's history (`HistoryScroll`,
 * `terminal/control/historyScroll.ts`) tells the painter and the view. The
 * wheel over a program that takes the mouse stays in lines
 * (`wheelLines.ts`).
 */

import { BELOW_ROWS } from "../../ipc/terminalControl";
import { FINE_PX, pixelsOf, TICK_GAP_MS } from "./wheelLines";

/** What a wheel event says of itself (`WheelEvent`'s fields). */
export interface WheelDelta {
  readonly deltaY: number;
  readonly deltaMode: number;
  /**
   * Chromium's legacy `wheelDeltaY`: a mouse's notches in multiples of 120
   * whatever pixels they scroll, a trackpad's `-3 × deltaY`.
   */
  readonly wheelDeltaY?: number;
}

/**
 * Whether an event, taken alone, is a mouse's notch (glided) rather than a
 * trackpad's pixels (followed): lines or pages; Chromium's own count
 * (`wheelDeltaY` is `-3 × deltaY` for a trackpad, whole notches of 120 for
 * a wheel, a Mac's accelerated notch being a few pixels); else a notch's
 * size of pixels.
 */
export function isNotch(event: WheelDelta): boolean {
  if (event.deltaMode !== 0) return true;
  const ticks = event.wheelDeltaY;
  if (ticks !== undefined && ticks !== 0) {
    if (Math.abs(ticks + 3 * event.deltaY) <= 3) return false;
    if (ticks % 120 === 0) return true;
  }
  return Math.abs(event.deltaY) >= FINE_PX;
}

/**
 * The kind of a movement, decided by its first event and kept to its end:
 * a flick's fast events (often a notch's size of pixels) stay followed,
 * and a notch's are glided. A movement is the events one way, none more
 * than `TICK_GAP_MS` after the last (`wheelLines.ts`'s tick).
 */
export class WheelKind {
  private notched = false;
  private dir = 0;
  private at = -Infinity;

  /** Whether the event at `now` (ms) is a notch's. */
  notch(event: WheelDelta, now: number): boolean {
    const dir = Math.sign(event.deltaY);
    if (dir !== this.dir || now - this.at > TICK_GAP_MS)
      this.notched = isNotch(event);
    this.dir = dir;
    this.at = now;
    return this.notched;
  }
}

/**
 * An event's pixels (down positive), `line` pixels a row and `page` rows
 * a page; a notch's move at least a row.
 */
export function wheelPixels(
  event: WheelDelta,
  notch: boolean,
  line: number,
  page: number,
): number {
  const px = pixelsOf(event.deltaY, event.deltaMode, line, page);
  if (px === 0 || !notch) return px;
  return Math.sign(px) * Math.max(Math.abs(px), line);
}

/** Where the view is, as the painted grid says (`VtFrame.top`, `back`). */
export interface ViewAt {
  /** Rows of the history above the screen. */
  readonly top: number;
  /** Rows of the history under it. */
  readonly back: number;
}

/**
 * The wheel's `px` from a rest of `rest` pixels (from the painted grid's
 * first row, down positive): the new rest, kept within the history, and
 * the lines to ask the engine for, its view being `owed` lines on from the
 * painted grid already (asked, not yet painted).
 */
export function wheelAim(
  rest: number,
  px: number,
  at: ViewAt,
  owed: number,
  line: number,
): { readonly rest: number; readonly lines: number } {
  if (!(line > 0)) return { rest, lines: 0 };
  const to = Math.min(at.back * line, Math.max(-at.top * line, rest + px));
  const dir = Math.sign(px);
  // The display's top in rows, from the painted grid's first row.
  const p = to / line;
  const fits = (c: number) =>
    dir > 0
      ? c <= p && p <= c + 1
      : dir < 0
        ? c + 1 <= p && p <= c + BELOW_ROWS
        : c <= p && p <= c + BELOW_ROWS;
  // At the bottom the engine's view is there too, where output shows as it
  // comes: not a row up with the last row drawn under it.
  const bottom = to === at.back * line;
  if (bottom ? owed === at.back : fits(owed)) return { rest: to, lines: 0 };
  const want = bottom
    ? at.back
    : Math.min(at.back, Math.max(-at.top, Math.floor(p) - (dir < 0 ? 1 : 0)));
  return { rest: to, lines: want - owed };
}

/**
 * The lines asked of the engine's view that its frames have not shown yet:
 * every `wheel` message in order, each frame saying how many it took
 * (`VtFrame.wheels`).
 */
export class WheelsOwed {
  private readonly asked: number[] = [];

  /** Lines asked, not yet in a painted frame. */
  get owed(): number {
    let sum = 0;
    for (const lines of this.asked) sum += lines;
    return sum;
  }

  /** A `wheel` message sent. */
  ask(lines: number): void {
    this.asked.push(lines);
  }

  /** A frame took `wheels` of them. */
  took(wheels: number): void {
    this.asked.splice(0, Math.max(0, wheels));
  }

  /** A new view: nothing is owed. */
  reset(): void {
    this.asked.length = 0;
  }
}
