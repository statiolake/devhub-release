/**
 * A landing: a motion already under way eased onto an exact place, in one
 * piece — it leaves at the speed the motion had and arrives at rest, with no
 * stop before it and no second move after it (docs/motion.md, "Scrolling").
 *
 * The path is a cubic Hermite curve from `from` to `to` over `ms`, starting
 * with the motion's own velocity and ending with none. Its starting slope is
 * kept between 1.5 and 3 times the mean speed (`d / ms`): within that the
 * curve only slows down, never speeds up (from 1.5) and never passes its
 * target (up to 3, where it is the ease-out cubic). A motion going faster
 * than that for its distance is let go to 3 times (it slows at once, as its
 * input stopped); one going slower — from rest, or a momentum taken on
 * after the display stood — takes the longest allowed and leaves at 1.5
 * times its mean speed at once: never slower. A curve that set off slower
 * than it goes later is the ease-in-out the person felt as sticking
 * ("最初よりも中間のほうが移動量が多くて、典型的な詰まった感じ"): every
 * curve here is fastest in its first frame.
 *
 * A target that changes mid-way (`retarget`) starts a new curve from where
 * the old one is and at its velocity, or faster: position is continuous,
 * and velocity never drops at a retarget, however often it changes.
 *
 * Pure and framework-free: pixel scrolling of Neovim's windows
 * (`neovim/smoothScroll.ts`) lands on a row with it, and a `gui.document`'s
 * scroll (`neovim/documentMotion.ts`) moves on its curves; anything that
 * scrolls to an exact place after a gesture can.
 */

export interface Landing {
  readonly from: number;
  readonly to: number;
  /** When it starts and how long it takes (ms). */
  readonly start: number;
  readonly ms: number;
  /** The starting slope, in px over the whole curve (velocity × ms). */
  readonly slope: number;
}

export interface LandingOptions {
  /** The shortest landing (ms). */
  readonly minMs?: number;
  /** The longest landing for a distance of `px` (ms). */
  readonly maxMs?: (px: number) => number;
}

/** The shortest landing: three frames, so a short one is still seen eased. */
export const LAND_MIN_MS = 80;

/** A row's worth lands in about 200 ms at most, a long glide in 600. */
export function landMaxMs(px: number): number {
  return Math.min(600, 120 + 6 * px);
}

/** The starting slope over the mean speed the duration is picked for. */
const SLOPE = 2.5;

/**
 * A landing from `from`, moving at `velocity` (px/ms, signed), onto `to`,
 * starting at `now`. A velocity away from `to` counts as none: the curve
 * never goes back.
 */
export function land(
  from: number,
  velocity: number,
  to: number,
  now: number,
  options: LandingOptions = {},
): Landing {
  const d = Math.abs(to - from);
  if (d === 0) return { from, to, start: now, ms: 0, slope: 0 };
  const dir = Math.sign(to - from);
  const v = Math.max(0, velocity * dir);
  const minMs = options.minMs ?? LAND_MIN_MS;
  const maxMs = Math.max(minMs, (options.maxMs ?? landMaxMs)(d));
  const ms = Math.min(maxMs, Math.max(minMs, (SLOPE * d) / v));
  const slope = Math.min(3 * d, Math.max(1.5 * d, v * ms));
  return { from, to, start: now, ms, slope: dir * slope };
}

/**
 * A wheel's glide (a tick's line, a tmux pane's scroll, a key's ease) from
 * `from`, moving at `velocity` (px/ms, signed), onto `to` in `ms`: the
 * ease-out cubic `1 - (1 - t)³`, which leaves at three times its mean speed
 * — over `GLIDE_MS` (120 ms) its first 16 ms frame covers 36% of the way,
 * half in 25 ms, 90% in 65 — and only slows from there. A glide taken on
 * mid-way (a notch while the last one glides, the rows Neovim drew coming)
 * starts from where it is and at least as fast as it goes: faster than its
 * ease-out would leave, it is shortened so it leaves at its own speed
 * (`3·d / v`), never longer than `ms`. Velocity never drops at a retarget,
 * so notches in quick succession are one motion that speeds up with each,
 * never a stop and a new start.
 */
export function glideOn(
  from: number,
  velocity: number,
  to: number,
  now: number,
  ms: number,
): Landing {
  const d = to - from;
  if (d === 0 || ms <= 0) return { from, to, start: now, ms: 0, slope: 0 };
  const v = Math.max(0, velocity * Math.sign(d));
  const span = v * ms > 3 * Math.abs(d) ? (3 * Math.abs(d)) / v : ms;
  return { from, to, start: now, ms: span, slope: 3 * d };
}

/** The same glide onto `to` instead, from where and how fast it is at `now` (`glideOn`). */
export function reglide(
  l: Landing,
  to: number,
  now: number,
  ms: number,
): Landing {
  const { pos, vel } = landingAt(l, now);
  return glideOn(pos, vel, to, now, ms);
}

/**
 * A move that starts from rest at its own pace: the ease-out cubic, as a
 * landing (its starting slope three times its mean speed — the fastest that
 * never passes its target). A tick's glide and a key's ease are this.
 */
export function easeOutLanding(
  from: number,
  to: number,
  start: number,
  ms: number,
): Landing {
  return { from, to, start, ms, slope: 3 * (to - from) };
}

/** Where a landing is at `now`, how fast it goes there (px/ms), and whether it is over. */
export function landingAt(
  l: Landing,
  now: number,
): { pos: number; vel: number; done: boolean } {
  const t = l.ms > 0 ? (now - l.start) / l.ms : 1;
  if (t >= 1) return { pos: l.to, vel: 0, done: true };
  const s = Math.max(0, t);
  const d = l.to - l.from;
  const m = l.slope;
  const pos =
    l.from + d * (3 * s * s - 2 * s * s * s) + m * (s - 2 * s * s + s * s * s);
  const vel = (d * (6 * s - 6 * s * s) + m * (1 - 4 * s + 3 * s * s)) / l.ms;
  return { pos, vel, done: false };
}

/** The same landing onto `to` instead, from where and how fast it is at `now`. */
export function retarget(
  l: Landing,
  to: number,
  now: number,
  options?: LandingOptions,
): Landing {
  const { pos, vel } = landingAt(l, now);
  return land(pos, vel, to, now, options);
}

/** Moves every place a landing knows by `d` (the frame it is measured in moved). */
export function moved(l: Landing, d: number): Landing {
  return { ...l, from: l.from + d, to: l.to + d };
}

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

/** The most a momentum tail's pixels are scaled by, each way (`tailBias`). */
export const TAIL_BIAS = { lo: 0.6, hi: 1.6 };

/**
 * A momentum tail blended onto a boundary: the factor a momentum event's
 * pixels `dy` are scaled by, `from` where the motion is (before the event)
 * and `tail` the pixels its momentum is predicted to have still to come
 * (`dir` the way it goes), so that where it is predicted to stop is the
 * boundary nearest to where it would have stopped (`boundary`: the
 * nearest one to a place, or with a way the first at or past it) — ahead of `from`, never behind it. Taken
 * again at each event, as the prediction gets better: no knowledge of
 * where the momentum ends is needed, the stop is on the boundary already,
 * and the last move onto a line after it (the snap the person saw: "シュッ")
 * is gone. A momentum stopping short of what was predicted leaves the rest
 * to the landing. Bounded by `TAIL_BIAS`; 1 when there is nothing to blend
 * (no tail, or no boundary ahead).
 */
export function tailBias(
  from: number,
  dy: number,
  tail: number,
  dir: number,
  boundary: (x: number, dir?: number) => number,
): number {
  const travel = dy + dir * Math.max(0, tail);
  if (dir === 0 || dir * travel <= 0) return 1;
  let to = boundary(from + travel);
  // Never behind where the motion is: the next one ahead.
  if (dir * (to - from) <= 0) to = boundary(from + dir * 1e-3, dir);
  if (dir * (to - from) <= 0) return 1;
  return Math.min(TAIL_BIAS.hi, Math.max(TAIL_BIAS.lo, (to - from) / travel));
}

/**
 * A wheel gesture's momentum as its events tell it, for a surface that
 * has no landing of its own to tell it (`neovim/wheelLines.ts`: tmux's
 * copy mode, scrolled by lines): whether its events are a momentum — come
 * after a lift (a gap of a frame and a half at speed) or dying (a third of
 * its peak, from 0.9 px/ms) — and how far it is predicted to go on
 * (`remaining`, from how fast it has been dying), as `smoothScroll.ts`
 * tells them for a Neovim window.
 */
export class MomentumTail {
  private recent: { at: number; px: number }[] = [];
  private rates: { at: number; rate: number }[] = [];
  private peak = 0;
  private at = -Infinity;
  private rate = 0;
  /** The events are a momentum's (after a lift, or dying away). */
  momentum = false;

  /** Forget the gesture. */
  reset(): void {
    this.recent = [];
    this.rates = [];
    this.peak = 0;
    this.rate = 0;
    this.at = -Infinity;
    this.momentum = false;
  }

  /** An event of `px` (its size) at `now`; `fresh`: a gesture of its own starts with it. */
  feed(px: number, now: number, fresh: boolean): void {
    if (fresh) this.reset();
    else if (now - this.at >= 24 && this.rate > 0.3) {
      this.momentum = true;
    }
    this.recent.push({ at: now, px: Math.abs(px) });
    while (this.recent.length > 0 && this.recent[0]!.at <= now - 64)
      this.recent.shift();
    this.rate =
      this.recent.reduce((sum, e) => sum + e.px, 0) /
      Math.min(64, now - this.recent[0]!.at + 16);
    this.rates.push({ at: now, rate: this.rate });
    while (this.rates.length > 1 && this.rates[0]!.at < now - 3 * 64)
      this.rates.shift();
    this.peak = Math.max(this.peak, this.rate);
    if (this.rate < 0.3 && this.peak >= 0.9) this.momentum = true;
    this.at = now;
  }

  /** How many more pixels the momentum is predicted to move (as `smoothScroll.ts`'s `tailOf`). */
  remaining(): number {
    const then = this.rates[0];
    if (this.rate <= 0 || !then) return 0;
    const span = this.at - then.at;
    const ratio = then.rate / this.rate;
    const tau = span >= 64 && ratio > 1.05 ? span / Math.log(ratio) : 60;
    return 0.7 * this.rate * Math.min(200, Math.max(60, tau));
  }
}
