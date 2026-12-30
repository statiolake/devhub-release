/**
 * A landing: a motion eased onto an exact place, in one piece, at rest there
 * with no second move after it (docs/motion.md, "Scrolling").
 *
 * The path is a cubic Hermite curve from `from` to `to` over `ms`, starting
 * with `slope` and ending with no speed. Its slope is three times its mean
 * speed (the ease-out cubic, `glideOn`), the fastest that never passes its
 * target, so it is fastest in its first frame: a curve that sets off slower
 * than it goes later is an ease-in-out, which is felt as sticking.
 */

/** A frame, at 60 Hz (ms). */
export const FRAME_MS = 16;

export interface Landing {
  readonly from: number;
  readonly to: number;
  /** When it starts and how long it takes (ms). */
  readonly start: number;
  readonly ms: number;
  /** The starting slope, in px over the whole curve (velocity × ms). */
  readonly slope: number;
}

/**
 * A glide from `from`, moving at `velocity` (px/ms, signed), onto `to` in `ms`:
 * the ease-out cubic `1 - (1 - t)³` (`docs/motion.md`, "Scrolling"). One going
 * faster than its ease-out would leave is shortened so it leaves at its own
 * speed (`3·d / v`): velocity never drops at a retarget.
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

/** Where something moving is, and how fast it goes (px/ms). */
export interface Going {
  readonly pos: number;
  readonly vel: number;
}

/** Where a landing is at `now`, and whether it is over. */
export function landingAt(
  l: Landing,
  now: number,
): Going & { readonly done: boolean } {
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

/** Moves every place a landing knows by `d` (the frame it is measured in moved). */
export function moved(l: Landing, d: number): Landing {
  return { ...l, from: l.from + d, to: l.to + d };
}
