/**
 * A wheel gesture's motion as its events tell it, shared by every surface
 * that scrolls by lines (`docs/motion.md`, "Scrolling"): a tmux pane's
 * copy mode (`grid/wheelLines.ts`), which sends copy-mode scroll commands.
 *
 * - *Velocity*: the gesture's speed over the last `RATE_MS` (px/ms).
 * - *Momentum*: whether its events are a trackpad's momentum — come after
 *   a lift (a gap of a frame and a half at speed) or dying away (a third
 *   of its peak, from 0.9 px/ms).
 * - *Stop*: where the momentum will stop, from how it decays. A Mac's
 *   momentum decays exponentially (each frame's pixels about ×0.93–0.95 of
 *   the last) until it is under a fraction of a pixel a frame, where the
 *   events stop: its time constant is fitted (least squares on the log of
 *   its speed) and what is still to come is `(v − v_end) · τ`.
 * - *Landing*: the line boundary nearest that stop, never behind the
 *   motion (`landingLine`).
 * - *Tail bias*: each momentum event's pixels are scaled (`tailBias`,
 *   bounded) so that the predicted stop is that boundary. Taken again at
 *   every event, as the fit gets better: the motion decelerates onto the
 *   line as the momentum dies, with no snap onto it after, no overshoot
 *   and no settle of its own.
 */

/** How long the speed is read over (ms). */
export const RATE_MS = 64;

/** A frame, at 60 Hz (ms). */
const FRAME_MS = 16;

/** A gap this long at speed is a lift: what follows is the momentum (ms). */
const LIFT_GAP_MS = 24;

/**
 * The speed (px/ms) under which a Mac's momentum sends no more events: a
 * quarter of a pixel a frame.
 */
export const MOMENTUM_END_RATE = 0.01;

/** How long the decay is fitted over (ms). */
const FIT_MS = 4 * RATE_MS;

/** A momentum's time constant, as fitted: bounded (ms). */
const TAU = { lo: 60, hi: 320, guess: 220 };

/** The most a momentum event's pixels are scaled by, each way (`tailBias`). */
export const TAIL_BIAS = { lo: 0.6, hi: 1.6 };

/**
 * The first multiple of `step` at or past `x` going `dir` (nearest when
 * still): rounding the way a motion goes, never back. Within a millionth of
 * one, it is that one.
 */
export function aheadOf(x: number, step: number, dir: number): number {
  const n = x / step;
  if (dir > 0) return Math.ceil(n - 1e-6) * step;
  if (dir < 0) return Math.floor(n + 1e-6) * step;
  return Math.round(n) * step;
}

/**
 * The line boundary (a multiple of `step`) a motion at `from` going `dir`
 * with `travel` still to go (signed) lands on: the nearest to where it
 * would stop, never behind `from` (the next one ahead then).
 */
export function landingLine(
  from: number,
  travel: number,
  dir: number,
  step: number,
): number {
  const to = Math.round((from + travel) / step) * step;
  if (dir === 0 || dir * (to - from) > -1e-6) return to;
  return aheadOf(from, step, dir);
}

/**
 * The factor a momentum event's pixels `dy` are scaled by, `from` where
 * the motion is (before the event) and `tail` the pixels its momentum is
 * predicted to have still to come (`dir` the way it goes), so that where
 * it is predicted to stop is a line boundary (`landingLine`). Bounded by
 * `TAIL_BIAS`; 0 once the motion is on the line it lands on (the last
 * fractions of a pixel a momentum sends move nothing); 1 when there is
 * nothing to blend. `quantized`: the surface shows whole lines only, and
 * the one behind `from` is shown already (tmux) — a stop nearer it than
 * the next is that one: the rest moves nothing, no late line.
 */
export function tailBias(
  from: number,
  dy: number,
  tail: number,
  dir: number,
  step: number,
  quantized = false,
): number {
  const travel = dy + dir * Math.max(0, tail);
  if (dir === 0 || dir * travel <= 0) return 1;
  if (quantized) {
    const near = Math.round((from + travel) / step) * step;
    if (dir * (near - from) <= 1e-6) return 0;
  }
  const to = landingLine(from, travel, dir, step);
  if (Math.abs(to - from) < 1e-6) return 0;
  if (dir * (to - from) < 0) return 1;
  // This event reaches it: onto it exactly, never past.
  if (dir * (to - from) <= dir * dy) return (to - from) / dy;
  return Math.min(TAIL_BIAS.hi, Math.max(TAIL_BIAS.lo, (to - from) / travel));
}

export class WheelMomentum {
  private recent: { at: number; px: number }[] = [];
  private rates: { at: number; rate: number }[] = [];
  private peak = 0;
  private at = -Infinity;
  /** The speed over the last `RATE_MS` (px/ms, unsigned). */
  rate = 0;
  /** The way it goes (down positive). */
  dir = 0;
  /** The events are a momentum's (after a lift, or dying away). */
  momentum = false;

  /** Forget the gesture. */
  reset(): void {
    this.recent = [];
    this.rates = [];
    this.peak = 0;
    this.rate = 0;
    this.dir = 0;
    this.at = -Infinity;
    this.momentum = false;
  }

  /** An event of `px` (signed) at `now`; `fresh`: a gesture of its own starts with it. */
  feed(px: number, now: number, fresh: boolean): void {
    const dir = Math.sign(px);
    if (fresh || (dir !== 0 && this.dir !== 0 && dir !== this.dir))
      this.reset();
    const lift = now - this.at >= LIFT_GAP_MS;
    if (lift && this.rate > 0.3 && !this.momentum) {
      // After the lift: the momentum's own speed and decay from here. Its
      // first event's pixels are over the whole gap since the finger's last
      // event, not a frame: that event (its pixels not counted) starts the
      // window, so the speed is not taken as the gap over a frame — twice
      // the momentum's at a 33 ms lift, a lead of lines taken back after.
      this.momentum = true;
      this.recent = [{ at: this.at, px: 0 }];
      this.rates = [];
    }
    if (dir !== 0) this.dir = dir;
    this.recent.push({ at: now, px: Math.abs(px) });
    // The events in the window, and the one before it: the pixels after
    // that one over the time since (uneven gaps count as they are).
    while (this.recent.length > 2 && now - this.recent[1]!.at >= RATE_MS)
      this.recent.shift();
    const first = this.recent[0]!;
    this.rate =
      this.recent.length < 2 || now - first.at > 2 * RATE_MS
        ? Math.abs(px) / FRAME_MS
        : this.recent.slice(1).reduce((s, e) => s + e.px, 0) / (now - first.at);
    this.rates.push({ at: now, rate: this.rate });
    this.rates = this.rates.filter((r) => r.at >= now - FIT_MS);
    this.peak = Math.max(this.peak, this.rate);
    if (this.rate < 0.3 && this.peak >= 0.9) this.momentum = true;
    this.at = now;
  }

  /** The velocity (px/ms, signed). */
  velocity(): number {
    return this.dir * this.rate;
  }

  /** The momentum's time constant (ms), fitted to how its speed has decayed. */
  tau(): number {
    const pts = this.rates.filter((r) => r.rate > 0);
    if (pts.length < 3 || pts.at(-1)!.at - pts[0]!.at < RATE_MS)
      return TAU.guess;
    const n = pts.length;
    const mt = pts.reduce((s, p) => s + p.at, 0) / n;
    const ml = pts.reduce((s, p) => s + Math.log(p.rate), 0) / n;
    let num = 0;
    let den = 0;
    for (const p of pts) {
      num += (p.at - mt) * (Math.log(p.rate) - ml);
      den += (p.at - mt) ** 2;
    }
    const slope = den > 0 ? num / den : 0;
    if (slope >= 0) return TAU.hi;
    return Math.min(TAU.hi, Math.max(TAU.lo, -1 / slope));
  }

  /** How many more pixels the momentum is predicted to move (unsigned). */
  remaining(): number {
    if (this.rate <= 0) return 0;
    const tau = this.tau();
    // The rate is a trailing mean over the window: of a decaying speed, it
    // is ahead of the speed now.
    const w = Math.max(FRAME_MS, this.at - this.recent[0]!.at);
    const x = w / tau;
    const now = (this.rate * x) / Math.expm1(x);
    return Math.max(0, now - MOMENTUM_END_RATE) * tau;
  }

  /**
   * How long (ms) the momentum is predicted to take to move `px` more
   * (unsigned), or to stop when that is further than it goes.
   */
  timeTo(px: number): number {
    if (!this.momentum || this.rate <= MOMENTUM_END_RATE) return 0;
    const tau = this.tau();
    const left = this.remaining();
    if (px >= left) return tau * Math.log(this.rate / MOMENTUM_END_RATE);
    return -tau * Math.log1p(-px / (left + MOMENTUM_END_RATE * tau));
  }

  /** How many pixels the momentum is predicted to move over the next `ms` (unsigned). */
  ahead(ms: number): number {
    if (!this.momentum) return 0;
    return this.remaining() * -Math.expm1(-ms / this.tau());
  }

  /**
   * A momentum event's pixels `px`, `from` where the motion is: scaled so
   * the predicted stop is a multiple of `step` (`tailBias`, `quantized`
   * for a surface of whole lines). As they are
   * when it is not a momentum.
   */
  bias(from: number, px: number, step: number, quantized = false): number {
    if (!this.momentum || px === 0) return px;
    return (
      px * tailBias(from, px, this.remaining(), Math.sign(px), step, quantized)
    );
  }

  /** Where the motion at `from` is predicted to stop, on a line (`landingLine`). */
  landing(from: number, step: number): number {
    if (!this.momentum) return aheadOf(from, step, this.dir);
    return landingLine(from, this.dir * this.remaining(), this.dir, step);
  }
}
