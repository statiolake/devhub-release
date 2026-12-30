/**
 * The wheel over the terminal's own history, in pixels: where the view goes
 * to rest, a row or between two (`docs/motion.md`, "Scrolling"), and the
 * whole lines the engine's view is asked to move so that the rows the display
 * shows are drawn (`docs/terminal-mode.md`, "The wheel").
 */

import { clamp } from "../../model/clamp";
import { type VtFrame, BELOW_ROWS } from "../../ipc/terminalControl";
import { WheelMovement, FINE_PX, pixelsOf } from "./wheelLines";

export interface WheelDelta extends Pick<WheelEvent, "deltaY" | "deltaMode"> {
  /**
   * Chromium's legacy `wheelDeltaY`: a mouse's notches in multiples of 120
   * whatever pixels they scroll, a trackpad's `-3 × deltaY`.
   */
  readonly wheelDeltaY?: number;
}

/**
 * Whether an event, taken alone, is a mouse's notch (glided) rather than a
 * trackpad's pixels (followed). A Mac's slowly turned notch is a few pixels,
 * so Chromium's count goes before the size.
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
 * The kind of a movement, decided by its first event and kept to its end
 * (`docs/motion.md`, "Scrolling").
 */
export class WheelKind {
  private notched = false;
  private readonly movement = new WheelMovement();

  notch(event: WheelDelta, now: number): boolean {
    if (this.movement.begins(Math.sign(event.deltaY), now))
      this.notched = isNotch(event);
    return this.notched;
  }
}

/** An event's pixels (down positive), `line` pixels a row and `page` rows a page. */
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

/** Where the view is, as the painted grid says: the rows of the history above the screen, and under it. */
export type ViewAt = Required<Pick<VtFrame, "top" | "back">>;

/**
 * The wheel's `px` from a rest of `rest` pixels (from the painted grid's
 * first row, down positive): the new rest, kept within the history, and
 * the lines to ask the engine for, its view being `owed` lines on from the
 * painted grid already (asked, not yet painted).
 *
 * The engine's view is kept a row ahead of the wheel (`docs/motion.md`,
 * "Scrolling"): going down the display is at most a row below the engine's
 * top, going up at least a row below it.
 */
export function wheelAim(
  rest: number,
  px: number,
  at: ViewAt,
  owed: number,
  line: number,
): { readonly rest: number; readonly lines: number } {
  if (!(line > 0)) return { rest, lines: 0 };
  const to = clamp(rest + px, -at.top * line, at.back * line);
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
    : clamp(Math.floor(p) - (dir < 0 ? 1 : 0), -at.top, at.back);
  return { rest: to, lines: want - owed };
}

/**
 * The lines asked of the engine's view that its frames have not shown yet:
 * every `wheel` message in order, each frame saying how many it took
 * (`VtFrame.wheels`).
 */
export class WheelsOwed {
  private readonly asked: number[] = [];

  get owed(): number {
    let sum = 0;
    for (const lines of this.asked) sum += lines;
    return sum;
  }

  ask(lines: number): void {
    this.asked.push(lines);
  }

  took(wheels: number): void {
    this.asked.splice(0, Math.max(0, wheels));
  }

  /** A new view: nothing is owed. */
  reset(): void {
    this.asked.length = 0;
  }
}
