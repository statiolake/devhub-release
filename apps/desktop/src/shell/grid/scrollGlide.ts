/**
 * A grid's view gliding to its new place after it scrolled — a tmux pane's
 * copy mode moved by a key or the wheel: only what was drawn is animated.
 *
 * The view has a *display position* `off`, in pixels from the grid as it is
 * now (down positive). When the grid's view moves by some rows, what was
 * on screen is kept as a snapshot (the *ghost*, `GridPainter`'s canvas of
 * the grid as it was displayed); everything is then measured from the new
 * view, so the display stands where it was, the new grid moved back by the
 * rows it scrolled with the ghost beside it, and the display glides to rest
 * at 0 (`GLIDE_MS`, fastest first: `../landing.ts`'s `glideOn`, taken on
 * at the speed it has). The snapshot is the only thing drawn besides the
 * grid: rows neither covers are the grid's ground, never anything fetched.
 * A jump further than the grid is tall is drawn as one grid's slide: the
 * snapshot right beside the new grid, the two sliding through exactly one
 * grid's height.
 *
 * This file is the arithmetic, pure and unit-tested; the painter keeps the
 * ghosts and draws.
 */

import { glideOn, landingAt, moved, type Landing } from "../landing";

/**
 * How long a view glides to rest: VS Code's smooth wheel scroll is 125 ms.
 * On the ease-out cubic it is half way in 25 ms and 90% in 65.
 */
export const GLIDE_MS = 120;

/** A frame, at 60 Hz. */
const FRAME_MS = 16;

/** One grid's display, in pixels from the grid as it is (down positive). */
export interface ScrollView {
  /** Where the display is. */
  off: number;
  /** The snapshot's place, when there is one. */
  ghost: number | undefined;
  /** The display's glide to rest. */
  glide: Landing | undefined;
  /** How fast the display moves (px/ms, smoothed over frames), and where it was last frame. */
  vel: number;
  seen: { off: number; at: number } | undefined;
}

export function newScrollView(): ScrollView {
  return {
    off: 0,
    ghost: undefined,
    glide: undefined,
    vel: 0,
    seen: undefined,
  };
}

/** Whether a view shows anything but its grid as it is. */
export function isActive(view: ScrollView): boolean {
  return view.off !== 0 || view.glide !== undefined;
}

/** Where the display is at `now`, and how fast it goes. */
function at(view: ScrollView, now: number): { pos: number; vel: number } {
  if (!view.glide) return { pos: view.off, vel: view.vel };
  const { pos, vel } = landingAt(view.glide, now);
  return { pos, vel };
}

/**
 * The grid's view moved `rows` rows (down positive). The caller has just
 * taken the snapshot of the display as it is (at `off`); everything is now
 * measured from the new view, and the display glides on from where it is
 * at the speed it has, over `glideMs`.
 */
export function shifted(
  view: ScrollView,
  rows: number,
  rowHeight: number,
  textHeight: number,
  now: number,
  glideMs = GLIDE_MS,
): void {
  const { pos, vel } = at(view, now);
  let d = rows * rowHeight;
  // The snapshot is of the display as it was drawn (`off`).
  let ghost = view.off - d;
  // Never further than one grid from the new one.
  const cap = Math.max(rowHeight, textHeight);
  if (Math.abs(ghost) > cap) {
    const c = ghost - Math.sign(ghost) * cap;
    ghost -= c;
    d += c;
  }
  view.off = pos - d;
  view.ghost = ghost;
  if (view.seen) view.seen = { ...view.seen, off: view.seen.off - d };
  view.glide = view.glide ? moved(view.glide, -d) : undefined;
  glideTo(view, now, vel, glideMs);
}

/** The display's glide to rest, from where it is at the speed it has. */
function glideTo(view: ScrollView, now: number, vel: number, ms: number): void {
  if (view.glide && view.glide.to === 0) return;
  if (ms <= 0 || Math.abs(view.off) < 0.01) {
    view.off = 0;
    view.glide = undefined;
    return;
  }
  // From rest, it sets off as of the frame before: the frame it comes in
  // already moves.
  const start = view.glide ? now : now - FRAME_MS;
  const glide = glideOn(view.off, vel, 0, start, ms);
  view.glide = glide;
  view.off = landingAt(glide, now).pos;
}

/**
 * One frame: where the display is now. The display is snapped to device
 * pixels (`dpr`), so text stays crisp.
 */
export function step(
  view: ScrollView,
  now: number,
  rowHeight: number,
  dpr: number,
): void {
  const { pos, vel } = at(view, now);
  view.off = pos;
  if (view.glide && landingAt(view.glide, now).done) view.glide = undefined;
  glideTo(
    view,
    now,
    view.glide ? landingAt(view.glide, now).vel : vel,
    GLIDE_MS,
  );
  if (view.glide) view.off = landingAt(view.glide, now).pos;
  // At rest on the grid: exactly it.
  if (!view.glide && Math.abs(view.off) < 0.5) {
    view.off = Math.round(view.off / rowHeight) * rowHeight || 0;
    if (view.off === 0) view.ghost = undefined;
  }
  if (view.seen && now > view.seen.at) {
    const v = (view.off - view.seen.off) / (now - view.seen.at);
    view.vel = 0.5 * view.vel + 0.5 * v;
  }
  view.seen = { off: view.off, at: now };
  view.off = Math.round(view.off * dpr) / dpr;
}
