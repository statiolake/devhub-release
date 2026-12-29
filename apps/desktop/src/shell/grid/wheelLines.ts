/**
 * A wheel's deltas as whole steps (`docs/motion.md`, "Scrolling"), for a
 * program that scrolls itself: a mouse report to one that takes the mouse,
 * an arrow key to a pager that does not. A step's height is the caller's
 * (`terminal/control/mouse.ts`); it is called a line here.
 *
 * The rule: **every tick is at least a line, and no pixel is lost.**
 *
 * - A wheel event that starts a movement — the first after a pause of
 *   `TICK_GAP_MS`, or the first the other way — is a tick: it moves at
 *   least one line however small its delta. A mouse's notch on a Mac is a
 *   few pixels (4 for a slow turn, more as it accelerates), a Linux one 120
 *   and a trackpad's first event of a swipe one or two: each is at least a
 *   line.
 * - Within a movement, pixels add up and every whole line is given as it
 *   is reached. The line a tick took ahead of its pixels is paid back by
 *   the pixels after it (`carry` goes negative), so a swipe moves by the
 *   lines its pixels make, not one more per event.
 * - What a tick carries over its last whole line stays for the next one
 *   the same way; a pause forgives only what is owed (the next tick is a
 *   line again), never what was moved.
 */

import { clamp } from "../../model/clamp";
import { WheelMomentum } from "../wheelMomentum";
import { GLIDE_MS } from "./scrollGlide";

/**
 * The longest pause inside one movement. A trackpad's events, momentum
 * included, come every frame (8–17 ms); a mouse wheel turned slowly sends
 * its notches 60 ms or more apart, each one a tick.
 */
export const TICK_GAP_MS = 50;

/** The longest a momentum's line glides (ms). */
const MAX_GLIDE_MS = 600;

/** The share of a line a momentum's lead may be short of it and still give it. */
const MOMENTUM_NEAR = 0.4;

/** Pixels an event takes to be a notch's, not a trackpad's */
export const FINE_PX = 50;

/**
 * A wheel event's delta in pixels, `line` pixels a line and `page` lines a
 * page: `deltaMode` 1 is lines and 2 pages (Firefox, some mice).
 */
export function pixelsOf(
  delta: number,
  deltaMode: number,
  line: number,
  page: number,
): number {
  if (deltaMode === 1) return delta * line;
  return deltaMode === 2 ? delta * page * line : delta;
}

/** One movement of the wheel: the events one way, none more than `TICK_GAP_MS` after the last. */
export class WheelMovement {
  /** Which way it goes (`Math.sign`). */
  dir = 0;
  private at = -Infinity;

  /** An event going `dir` at `now` (ms): whether a new movement begins with it. */
  begins(dir: number, now: number): boolean {
    const begins = dir !== this.dir || now - this.at > TICK_GAP_MS;
    this.dir = dir;
    this.at = now;
    return begins;
  }

  /** The next event begins one, whichever way it goes. */
  end(): void {
    this.dir = 0;
    this.at = -Infinity;
  }
}

export class WheelLines {
  /** Pixels not given as lines yet (negative: a tick's line paid ahead). */
  private carry = 0;
  /** The gesture's momentum (`WheelMomentum`): its tail is blended onto a line. */
  private readonly tail = new WheelMomentum();
  private readonly movement = new WheelMovement();
  private glide = GLIDE_MS;

  /** How long the lines last given should glide (ms): longer as a momentum dies. */
  get glideMs(): number {
    return this.glide;
  }

  /**
   * The lines (down positive) a wheel event of `delta` moves, `line` pixels
   * a line (`page` lines a page).
   */
  lines(
    delta: number,
    deltaMode: number,
    line: number,
    page: number,
    now: number,
  ): number {
    if (delta === 0 || !(line > 0)) return 0;
    let px = pixelsOf(delta, deltaMode, line, page);
    const dir = Math.sign(px);
    const before = this.movement.dir;
    const tick = this.movement.begins(dir, now);
    // A trackpad's momentum (fine pixels, after a lift or dying away) is
    // blended onto the line it will stop on (`WheelMomentum.bias`): its last pixels
    // neither give a line of their own late, as it dies, nor are left
    // short of one — the line snapped in after the motion had all but
    // stopped. A finger's pixels, a notch's, are as they come.
    this.tail.feed(px, now, tick);
    if (
      !tick &&
      deltaMode === 0 &&
      Math.abs(px) < FINE_PX &&
      this.tail.momentum
    )
      px = this.tail.bias(this.carry, px, line, true);
    if (dir !== before) this.carry = 0;
    else if (tick) this.carry = dir * Math.max(0, dir * this.carry);
    this.carry += px;
    // A momentum's lines are given a glide ahead (`GLIDE_MS`), and
    // once all but reached (`MOMENTUM_NEAR`): the last one's glide ends as
    // the momentum does, not after it; what is left of it moves nothing
    // (`WheelMomentum.bias`, quantized).
    const momentum = !tick && deltaMode === 0 && this.tail.momentum;
    const lead = momentum ? dir * this.tail.ahead(GLIDE_MS) : 0;
    let n = Math.trunc(
      (this.carry + lead) / line + dir * (momentum ? MOMENTUM_NEAR : 1e-6),
    );
    if (tick && n === 0) n = dir;
    // Never a line the other way within a movement: a lead the momentum
    // fell short of stays owed (paid by the pixels after it), not taken
    // back — a line back is the scroll's correction the person sees.
    if (n * dir < 0) n = 0;
    this.carry -= n * line;
    // A momentum's line glides as long as the momentum takes to its next
    // one, or to its stop: one continuous slowing, line after line, onto
    // the last (`glideMs`).
    this.glide =
      momentum && n !== 0
        ? clamp(
            this.tail.timeTo(Math.max(0, line - dir * this.carry)),
            GLIDE_MS,
            MAX_GLIDE_MS,
          )
        : GLIDE_MS;
    return n;
  }

  /** Forget the movement (another pane, another window). */
  reset(): void {
    this.tail.reset();
    this.glide = GLIDE_MS;
    this.carry = 0;
    this.movement.end();
  }
}
