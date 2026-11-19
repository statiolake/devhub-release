/**
 * Pixel scrolling of a window, as VS Code and Zed scroll: the content
 * follows the trackpad pixel for pixel, while Neovim keeps `topline` a
 * whole line, its own, in its own grid.
 *
 * How: Neovim is led by a line. The window shows a *display position*
 * `off` pixels from Neovim's `topline` (negative: above it). Each time
 * Neovim scrolls its grid, what was on screen is kept as a *ghost* (an
 * image of the window's text area, `GridPainter`'s); the canvas, now
 * Neovim's new rows, and the ghost are drawn shifted by `off`, clipped to
 * the text area, and between them cover every row the display can be on.
 * A wheel moving the display past what they cover asks Neovim for one more
 * line ahead (`ScrollRequest`), so the next rows are there before they are
 * needed. When the wheel stops, Neovim is brought to the next whole line
 * the way the display was going (never back) and the display
 * eases onto it: at rest, what is shown is Neovim's grid, exactly.
 *
 * A gesture that moved by its pixels *lands* (`../landing.ts`) instead of
 * stopping and then settling: once its input ends (`LAND_GAP_MS` without an
 * event), or while a flick's momentum dies away (under `LAND_SPEED`, from
 * three times that), the row it will rest on is worked out — the next one
 * the way it goes, past what the momentum still has to come — Neovim is
 * asked for exactly that row, and the display eases onto it from the speed
 * it has, in one motion. Neovim's answer is where it lands: a wrapped line
 * Neovim can only rest at the start of, or the buffer's end, moves the
 * landing on, still in the one motion.
 *
 * Neovim scrolling by itself (`<C-d>`, `zz`, `j` past the edge, a search)
 * is the same shift: the ghost holds the old view and the display eases
 * from it to the new one in `EASE_MS`, without waiting for anything — the
 * keys and Neovim's state are not held back by a frame.
 *
 * This file is the arithmetic, pure and unit-tested; the painter keeps the
 * ghosts and draws, the editor sends the requests.
 */

import {
  aheadOf,
  glideOn,
  land,
  landingAt,
  moved,
  retarget,
  type Landing,
} from "../landing";
import { TICK_GAP_MS } from "./wheelLines";

/** A tick's glide gives up on its line this long after the tick, whatever Neovim does. */
const GLIDE_LIMIT_MS = 1000;

/** How long the display takes to ease onto Neovim's `topline`. */
export const EASE_MS = 90;

/** A frame, at 60 Hz. */
const FRAME_MS = 16;

/**
 * How long a wheel tick's line takes to glide in (`wheeled` with a row
 * height), and a tmux pane's copy-mode shift (`GridPainter.setShiftedGrids`):
 * VS Code's smooth wheel scroll is 125 ms. On the ease-out cubic it is half
 * way in 25 ms and 90% in 65, so a tick answers in the frame it lands in
 * and settles without a visible stop.
 */
export const GLIDE_MS = 120;

/** How long after the last wheel event the display settles. */
export const WHEEL_IDLE_MS = 110;

/**
 * How long without a wheel event a gesture moving by its pixels has ended
 * and lands: longer than a trackpad's events are apart (8–17 ms, a frame or
 * two when the page is busy and they come together), shorter than a pause.
 */
export const LAND_GAP_MS = 40;

/**
 * A flick's momentum dying away lands from this speed (px/ms, 5 px a frame)
 * — when it went three times as fast — while its last events still come:
 * on the row past where they will take it.
 */
export const LAND_SPEED = 0.3;

/** Under this (px) an event is a momentum's last, or a slow drag's: not a momentum (re)starting. */
const TAIL_PX = 3;

/**
 * How long after a gesture's last event one the same way is still that
 * gesture: a Mac's momentum starts tens of ms to more than 100 ms after the
 * finger lifts (and a wheel's free spin sends its last notches further and
 * further apart), and comes on with gaps of its own. Neither a tick nor a
 * new gesture: it goes on with the motion under way (`wheeled`).
 */
export const RESUME_MS = 250;

/**
 * A gesture of fine events (a trackpad, a Mac's accelerated or smooth
 * wheel: under this many px each, smoothed) stopping at speed is a finger
 * lifted, its momentum to come: its landing coasts on this long at the
 * speed it had (`COAST_MS`), so it is still moving when the momentum comes
 * and takes it on. A Linux notch is 120 px: its bursts do not coast.
 */
const FINE_PX = 50;
export const COAST_MS = 40;

/** Fine events at speed this long apart (a frame and a half) have stopped: a lift. */
const LIFT_GAP_MS = 24;

/** How long the wheel's rate is read over (ms). */
const RATE_MS = 64;

/** How long a flick's momentum is taken to last, at most and at least (ms). */
const TAIL_MS = { lo: 60, hi: 200 };

/**
 * How long a request Neovim answered may stay unseen before another may
 * go: Neovim's own wheel (sent outside Normal mode) does not always scroll
 * (the first turn in a terminal leaves Terminal mode), and says nothing
 * when it does not. Until its answer comes, a request is never given up:
 * a busy Neovim (a file just opened) would otherwise be sent one request
 * after another and scroll by all of them.
 */
const REQUEST_TIMEOUT_MS = 60;

/** A scroll Neovim says it made shows in its next redraw; this is ample. */
const SCROLLED_TIMEOUT_MS = 500;

/** One window's display, in pixels from Neovim's `topline` (down positive). */
export interface ScrollView {
  /** Where the display is. */
  off: number;
  /** Where the wheel wants it. */
  want: number;
  /** The ghost's position, when there is one. */
  ghost: number | undefined;
  /**
   * The direction of the request in flight (0: none), when it went, and
   * when to give up on seeing it (from its answer).
   */
  pending: number;
  pendingAt: number;
  deadline: number;
  /** A direction Neovim did not scroll in when asked (the buffer's end). */
  stuck: number;
  /** The last wheel event: its time and direction. */
  wheelAt: number;
  dir: number;
  /**
   * The ease onto `topline` (to 0, `glideOn`), and how long one takes: a
   * scroll that comes while one is on takes it on at its speed or faster.
   */
  ease: Landing | undefined;
  easeMs: number;
  /**
   * A tick's glide to the line it asked for (`glideOn`): its curve, onto
   * as much of `want` as is drawn, taken on from where and how fast it is
   * whenever that changes (the next notch, Neovim's rows coming, a swipe's
   * pixels); the display's speed when it began, before the curve has any;
   * when the tick came; when it ends — `GLIDE_MS` from the first frame its
   * line can move (undefined: not moved yet), a swipe's pixels meanwhile
   * folded into the same end. It ends on `want`.
   */
  glide:
    | {
        curve: Landing;
        vel: number;
        since: number;
        end: number | undefined;
        /** Pixels came after the tick: Neovim is led ahead of them as of a swipe. */
        fed: boolean;
      }
    | undefined;
  /** Pixels a tick moved ahead of the wheel, which its next pixels pay. */
  credit: number;
  /** The settling line request has been made for this rest. */
  settled: boolean;
  /** How long Neovim takes to answer a request with its scroll (ms). */
  rtt: number;
  /** How fast the wheel goes (px/ms, smoothed). */
  speed: number;
  /**
   * The furthest the display went each way in this gesture, as `off` is
   * measured: where the wheel would have pushed the cursor to (`SCROLL_LUA`).
   */
  reach: { lo: number; hi: number };
  /**
   * The landing under way (`../landing.ts`): its curve; whether it is a
   * flick's momentum, which may carry it further; the place Neovim was
   * asked to be at for it (undefined: not yet) and whether that answer is
   * awaited.
   */
  land:
    | { curve: Landing; momentum: boolean; asked?: number; asking: boolean }
    | undefined;
  /** The gesture has landed: nothing more is asked of Neovim for it. */
  landed: boolean;
  /**
   * It landed a flick's momentum: the last of it is let go (`wheeled`),
   * and the view is kept until the wheel rests (`isActive`).
   */
  flung: boolean;
  /**
   * The gesture moved by its pixels (its last event no tick) less than
   * `RESUME_MS` ago: an event the same way goes on with it. Keeps the view
   * (`isActive`) until then.
   */
  open: boolean;
  /** How big its events are (px, smoothed): fine, or a Linux notch's. */
  size: number;
  /** The wheel's rate (px/ms) over its last `RATE_MS`, and those events. */
  rate: number;
  recent: { at: number; px: number }[];
  /** Its rate over the last three `RATE_MS`, for how fast it dies (`tailOf`). */
  rates: { at: number; rate: number }[];
  /** The wheel's fastest in this gesture (`rate`), and when. */
  peak: { speed: number; at: number };
  /** Reduce Motion: the wheel's own movement only, no landing. */
  calm: boolean;
  /** How fast the display moves (px/ms, smoothed over frames), from where it was last frame. */
  vel: number;
  seen: { off: number; at: number } | undefined;
  /**
   * The places Neovim's view can rest on near it (`SCROLL_LUA`'s answer:
   * a line's start, not a wrapped line's other rows), in pixels as `off`
   * is measured, ascending, and the span they were told for; undefined:
   * every row, or not known.
   */
  rests: { at: number[]; lo: number; hi: number } | undefined;
  /**
   * The requests asked so far: an answer names its own (`seq` as it was
   * asked), so one that comes after its scroll was drawn and the next
   * request went is not taken for that one's.
   */
  seq: number;
  /**
   * How far past Neovim's grid the page reaches (`page.ts`), in pixels each
   * way from its top edge and its bottom edge: rows the display can move
   * onto before Neovim has drawn them (fetched rows, ghosted, then bars).
   * Zero: nothing past the grid but the ghost.
   */
  page: { above: number; below: number };
}

/**
 * The page past a window's grid (`ScrollView.page`), in pixels: set each
 * frame by the painter from the page it holds.
 */
export function paged(view: ScrollView, above: number, below: number): void {
  view.page = { above: Math.max(0, above), below: Math.max(0, below) };
}

export function newScrollView(): ScrollView {
  return {
    off: 0,
    want: 0,
    ghost: undefined,
    pending: 0,
    pendingAt: 0,
    deadline: Infinity,
    stuck: 0,
    wheelAt: -Infinity,
    dir: 0,
    ease: undefined,
    easeMs: EASE_MS,
    glide: undefined,
    credit: 0,
    settled: false,
    rtt: 30,
    speed: 0,
    reach: { lo: 0, hi: 0 },
    land: undefined,
    landed: false,
    flung: false,
    open: false,
    size: 0,
    peak: { speed: 0, at: 0 },
    rate: 0,
    recent: [],
    rates: [],
    page: { above: 0, below: 0 },
    calm: false,
    vel: 0,
    seen: undefined,
    rests: undefined,
    seq: 0,
  };
}

/** Whether a view shows anything but Neovim's grid as it is. */
export function isActive(view: ScrollView): boolean {
  return (
    view.off !== 0 ||
    view.want !== 0 ||
    view.ghost !== undefined ||
    view.pending !== 0 ||
    view.land !== undefined ||
    view.flung ||
    view.open
  );
}

/** The display positions the canvas and the ghost cover together. */
export function coverage(view: ScrollView): { lo: number; hi: number } {
  // The canvas covers the display at 0, the page as far past it as it
  // reaches, the ghost at its own place (next to them, or `shifted` jumps).
  const g = view.ghost ?? 0;
  return {
    lo: Math.min(g, -view.page.above),
    hi: Math.max(g, view.page.below),
  };
}

/**
 * Neovim scrolled the window `rows` screen rows (`win_viewport`'s
 * `scroll_delta`; down positive). The caller has just taken a ghost of the
 * display as it is (at `off`, before this); everything is now measured
 * from the new `topline`. A shift as tall as the text area leaves nothing
 * to ease through: the display jumps, as Neovim did.
 */
export function shifted(
  view: ScrollView,
  rows: number,
  rowHeight: number,
  textHeight: number,
  now: number,
  easeMs?: number,
): void {
  const d = rows * rowHeight;
  // The wheel's (or a settling request's) own doing, or Neovim's alone:
  // a key's scroll is not taken back, the display eases onto it.
  const led = view.pending !== 0 || now - view.wheelAt < WHEEL_IDLE_MS;
  // An ease under way is taken on from the frame before, where it was drawn
  // and how fast it went: the next one leaves at least as fast, and this
  // frame already moves (from the frame it lands in, a scroll on top of
  // one gliding stood a frame).
  const then = Math.min(now, Math.max(now - FRAME_MS, view.seen?.at ?? now));
  const easing = view.ease ? landingAt(view.ease, then).vel : view.vel;
  const under = view.ease !== undefined;
  view.ghost = view.off - d;
  view.off -= d;
  view.want -= d;
  if (view.glide) view.glide.curve = moved(view.glide.curve, -d);
  view.reach = { lo: view.reach.lo - d, hi: view.reach.hi - d };
  if (view.seen) view.seen = { ...view.seen, off: view.seen.off - d };
  if (view.rests && led) {
    const { at, lo, hi } = view.rests;
    view.rests = { at: at.map((r) => r - d), lo: lo - d, hi: hi - d };
  } else {
    view.rests = undefined;
  }
  const landing = view.land;
  if (landing && led) {
    landing.curve = moved(landing.curve, -d);
    if (landing.asked !== undefined) landing.asked -= d;
    if (landing.asking && Math.sign(rows) === view.pending) {
      landing.asking = false;
      neovimAt(landing, 0, view.dir, now);
    }
  } else if (landing) {
    view.land = undefined;
  }
  if (!led) {
    // Started a frame ago: the first frame drawn already shows the move,
    // so a key's scroll is seen as soon as it would be without easing —
    // unless the caller glides it in `easeMs` from the frame it lands in
    // (a tmux pane's scroll, `GridPainter.setShiftedGrids`).
    view.settled = true;
    view.easeMs = easeMs ?? EASE_MS;
    const start = under ? then : easeMs === undefined ? now - FRAME_MS : now;
    view.ease = glideOn(view.off, easing, 0, start, view.easeMs);
  } else if (view.ease) {
    if (easeMs !== undefined) view.easeMs = easeMs;
    view.ease = glideOn(view.off, easing, 0, then, view.easeMs);
  }
  if (view.pending !== 0 && Math.sign(rows) === view.pending) {
    view.rtt = 0.7 * view.rtt + 0.3 * Math.min(200, now - view.pendingAt);
    view.pending = 0;
  }
  view.stuck = 0;
  // The page moves with Neovim's grid: what it reaches past is the rows it
  // holds, now counted from the new top (the painter sets it again).
  // No page (none fetched, or past it): nothing.
  if (view.page.above > 0 || view.page.below > 0)
    view.page = {
      above: Math.max(0, view.page.above + d),
      below: Math.max(0, view.page.below - d),
    };
  // A jump: the display a window or more from Neovim's view, past what the
  // page reaches (the ghost would not meet the canvas and the page).
  if (
    view.off >= textHeight + view.page.below ||
    view.off <= -(textHeight + view.page.above)
  ) {
    view.off = 0;
    view.want = 0;
    view.ghost = undefined;
    view.ease = undefined;
    view.glide = undefined;
    view.land = undefined;
  }
}

/**
 * The wheel moved `dy` pixels (down positive). With `rowHeight`, a tick —
 * the first event after a pause of `TICK_GAP_MS`, or the first the other
 * way (`wheelLines.ts`) — moves the display at least to the next line past
 * where it was going, gliding there in `GLIDE_MS` (at once when `glide` is
 * false: Reduce Motion); the pixels after it pay that line back before the
 * display moves on, so a swipe goes by its pixels, under the finger.
 */
export function wheeled(
  view: ScrollView,
  dy: number,
  now: number,
  rowHeight?: number,
  glide = true,
): void {
  if (dy === 0) return;
  const dt = now - view.wheelAt;
  // The gesture under way goes on: its momentum after a pause, however
  // late within `RESUME_MS` and however big — not a tick, not a new one.
  const resume = view.open && Math.sign(dy) === view.dir && dt <= RESUME_MS;
  const fresh = dt > WHEEL_IDLE_MS && !resume;
  const tick =
    rowHeight !== undefined &&
    rowHeight > 0 &&
    !resume &&
    (dt > TICK_GAP_MS || Math.sign(dy) !== view.dir);
  const same = !fresh && Math.sign(dy) === view.dir;
  view.size = same ? 0.7 * view.size + 0.3 * Math.abs(dy) : Math.abs(dy);
  view.open = !tick;
  if (tick || !same) view.credit = 0;
  if (fresh) view.reach = { lo: view.off, hi: view.off };
  // A gesture's first event came a frame after it began, as far as is known.
  const speed = Math.abs(dy) / Math.max(8, fresh ? FRAME_MS : dt);
  view.speed = same ? 0.5 * view.speed + 0.5 * speed : speed;
  // Its rate over the last `RATE_MS`: a momentum's uneven gaps (a frame
  // taking two events, or none) make each event's own speed swing.
  if (!same) view.recent = [];
  view.recent.push({ at: now, px: Math.abs(dy) });
  while (view.recent.length > 0 && view.recent[0]!.at <= now - RATE_MS)
    view.recent.shift();
  // Over what of the window the gesture has had (its first event a frame).
  view.rate =
    view.recent.reduce((sum, e) => sum + e.px, 0) /
    Math.min(RATE_MS, now - view.recent[0]!.at + FRAME_MS);
  if (!same) view.rates = [];
  view.rates.push({ at: now, rate: view.rate });
  while (view.rates.length > 1 && view.rates[0]!.at < now - 3 * RATE_MS)
    view.rates.shift();
  if (!same || view.rate > view.peak.speed)
    view.peak = { speed: view.rate, at: now };
  // A momentum after a pause is a motion of its own to die away: how
  // fast it dies (`tailOf`) is told from its own peak.
  if (resume && dt >= LAND_GAP_MS && !view.land?.momentum) {
    view.peak = { speed: view.rate, at: now };
    view.rates = [{ at: now, rate: view.rate }];
  }
  view.wheelAt = now;
  view.dir = Math.sign(dy);
  view.calm = !glide;
  const landed = view.landed && same && !tick;
  view.landed = false;
  if (view.land) {
    // A flick's momentum still coming, or come after a pause: the landing
    // goes on (`step` takes it further, from its speed). A slow drag's few
    // pixels after a stop, a tick, the other way take over from where the
    // display is.
    if (same && !tick && (view.land.momentum || Math.abs(dy) >= TAIL_PX)) {
      view.land.momentum = true;
      view.want += dy;
      return;
    }
    view.land = undefined;
    if (same && !tick) owe(view);
    else view.want = view.off;
  }
  if (view.glide && !tick) {
    view.glide.fed = true;
    // A notch (a Linux notch's 120 px, not fine) in quick succession glides
    // its own `GLIDE_MS`, as a tick's line does: not folded into the end
    // of the one under way, which it would reach all at once.
    if (Math.abs(dy) >= FINE_PX) view.glide.end = undefined;
  }
  let move = dy;
  if (!tick && view.credit > 0) {
    const paid = Math.min(view.credit, Math.abs(move));
    view.credit -= paid;
    move -= view.dir * paid;
  }
  // The last of a flick's momentum, after it landed past where it takes
  // the wheel, or its last few pixels past the row it landed on: it stays
  // landed, nothing to ask — a dying momentum does not set off again for
  // a row of its own.
  if (
    landed &&
    (move === 0 || (view.flung && resume && Math.abs(dy) < TAIL_PX))
  ) {
    view.landed = true;
    return;
  }
  // A momentum that comes after the display stood or landed: the display
  // goes on from where it is, from its speed, on a landing's curve that
  // takes the momentum on — not jumping to its pixels' speed at once, the
  // second scroll a Mac's late momentum made.
  if (
    resume &&
    rowHeight !== undefined &&
    Math.abs(dy) >= TAIL_PX &&
    (landed || dt >= LAND_GAP_MS)
  ) {
    view.want += move;
    // From the frame before, where the display is, onto the row the
    // momentum takes it to: this frame already moves, at the momentum's
    // own rate if the display is slower — its events are the OS's motion,
    // taken as they come, not eased in again.
    view.land = {
      curve: land(
        view.off,
        view.dir * Math.max(view.dir * view.vel, view.rate),
        landingRow(view, rowHeight, true),
        Math.min(now, Math.max(now - FRAME_MS, view.seen?.at ?? now)),
      ),
      momentum: true,
      asking: false,
    };
    view.ease = undefined;
    view.settled = true;
    return;
  }
  if (tick && rowHeight !== undefined) {
    // A tick ends on a whole line: the nearest to where its pixels go, and
    // at least one past the line the display was on, or going to. What it
    // went past its pixels is paid by the next ones; what it fell short,
    // less than half a line, is let go (at rest it would be too).
    const line = Math.round(view.want / rowHeight);
    const to = view.want + move;
    const near = Math.round(to / rowHeight);
    const n =
      view.dir > 0 ? Math.max(near, line + 1) : Math.min(near, line - 1);
    view.credit = Math.max(0, view.dir * (n * rowHeight - to));
    move = n * rowHeight - view.want;
    // Taken on where one is under way (`advance` takes its curve on to the
    // new line, at its speed or faster), else from the display's speed.
    view.glide = glide
      ? view.glide
        ? { ...view.glide, since: now, end: undefined, fed: false }
        : {
            curve: {
              from: view.off,
              to: view.off,
              start: now,
              ms: 0,
              slope: 0,
            },
            vel: view.vel,
            since: now,
            end: undefined,
            fed: false,
          }
      : undefined;
  }
  view.want += move;
  view.ease = undefined;
  view.settled = false;
  // Neovim cannot go further that way: the wheel's surplus is dropped, so
  // turning back answers at once.
  if (view.stuck === view.dir) {
    const { lo, hi } = coverage(view);
    view.want = Math.min(hi, Math.max(lo, view.want));
  }
}

/**
 * Where a landing left the display ahead of the wheel: the wheel's pixels
 * pay that first (`credit`), as a tick's line ahead is paid, so the display
 * never goes back and does not set off again for pixels it already went.
 */
function owe(view: ScrollView): void {
  view.credit = Math.max(view.credit, view.dir * (view.off - view.want));
  view.want = view.off;
}

/**
 * What a request's answer says besides its code (`SCROLL_LUA`): the rows
 * Neovim's view went (`went`), and the rows it can rest on near it, from its
 * new top (`rests`; true: every row). Heard before `replied`. Until its
 * scroll is drawn, the display is measured from the view before it: what
 * is told is moved by `went`. A landing whose row Neovim could not rest on
 * (a wrapped line) knows now where Neovim is, and goes on to there at once
 * — before the redraw, still in its one motion.
 */
export function heard(
  view: ScrollView,
  went: number,
  rests: readonly number[] | true | undefined,
  rowHeight: number,
  now: number,
  seq = view.seq,
): void {
  // Its scroll not drawn yet: measured from the view before it.
  const ahead = view.pending !== 0 && seq === view.seq;
  const base = ahead ? went * rowHeight : 0;
  if (rests === true) view.rests = undefined;
  else if (rests && rests.length > 0) {
    const at = rests.map((r) => base + r * rowHeight).sort((a, b) => a - b);
    view.rests = { at, lo: at[0]!, hi: at.at(-1)! };
  }
  const landing = view.land;
  if (landing?.asking && ahead) neovimAt(landing, base, view.dir, now);
}

/**
 * Neovim's view is at `at` for the landing's request: where it could be —
 * past the row on a wrapped line, short of it at the buffer's end — and
 * the landing goes on to there; unless the landing went on further while
 * the request was out (more momentum), and asks again.
 */
function neovimAt(
  landing: NonNullable<ScrollView["land"]>,
  at: number,
  dir: number,
  now: number,
): void {
  if (
    landing.asked !== undefined &&
    dir * (landing.curve.to - landing.asked) > 0
  ) {
    landing.asked = undefined;
    return;
  }
  landing.asked = at;
  if (landing.curve.to !== at) landing.curve = retarget(landing.curve, at, now);
}

/** The first place Neovim's view can rest on at or past `x` going `dir`, if known there. */
function restAhead(
  view: ScrollView,
  x: number,
  dir: number,
): number | undefined {
  const rests = view.rests;
  if (!rests || dir === 0 || x < rests.lo || x > rests.hi) return undefined;
  const at = rests.at;
  if (dir > 0) return at.find((r) => r >= x - 1e-6);
  for (let i = at.length - 1; i >= 0; i -= 1)
    if (at[i]! <= x + 1e-6) return at[i];
  return undefined;
}

/**
 * A request answered (`SCROLL_LUA`'s code): 1 scrolled (its redraw is on
 * the way), 0 could not (an end of the buffer), 2 Neovim's own wheel sent
 * (it may not scroll), -1 nothing sent (a settling request Neovim cannot
 * take: the display eases where it is).
 */
export function replied(
  view: ScrollView,
  code: number,
  now: number,
  seq = view.seq,
): void {
  // Its scroll was drawn and another request went since: nothing to hear.
  if (view.pending === 0 || seq !== view.seq) return;
  const landing = view.land;
  if (landing?.asking && code !== 1 && code !== 2) {
    // Neovim could not go where the landing was going (the buffer's end, or
    // not in Normal mode): it lands where Neovim is.
    landing.asking = false;
    landing.asked = 0;
    if (landing.curve.to !== 0) landing.curve = retarget(landing.curve, 0, now);
  }
  if (code === 1) {
    view.deadline = now + SCROLLED_TIMEOUT_MS;
    return;
  }
  if (code === 2) {
    view.deadline = now + REQUEST_TIMEOUT_MS;
    return;
  }
  if (code === -1) {
    view.pending = 0;
    return;
  }
  view.stuck = view.pending;
  view.pending = 0;
  const { lo, hi } = coverage(view);
  view.want = Math.min(hi, Math.max(lo, view.want));
}

/** What a frame asks of Neovim: rows to scroll, ahead or back to rest. */
export interface ScrollRequest {
  readonly rows: number;
  /** A settling request: only if Neovim can scroll by exactly that. */
  readonly exact: boolean;
  /** A settling request's way the display was going (`restLines`). */
  readonly toward?: number;
}

/**
 * One frame: where the display is now, and what to ask Neovim. The display
 * is snapped to device pixels (`dpr`), so text stays crisp.
 */
export function step(
  view: ScrollView,
  now: number,
  rowHeight: number,
  textRows: number,
  dpr: number,
): ScrollRequest | undefined {
  const request = advance(view, now, rowHeight, textRows, dpr);
  if (view.seen && now > view.seen.at) {
    const v = (view.off - view.seen.off) / (now - view.seen.at);
    view.vel = 0.5 * view.vel + 0.5 * v;
  }
  view.seen = { off: view.off, at: now };
  return request;
}

/** How much further a flick's momentum is to take the wheel (px), from how it has died away so far. */
function tailOf(view: ScrollView): number {
  // How fast its rate has been dying: over the last `RATE_MS` to three of
  // them. Not clearly dying (or not known yet), it is taken to end soon —
  // further on is found as it comes (`landFrame`), never gone past.
  const then = view.rates[0];
  if (view.rate <= 0 || !then) return 0;
  const span = view.wheelAt - then.at;
  const ratio = then.rate / view.rate;
  const tau =
    span >= RATE_MS && ratio > 1.05 ? span / Math.log(ratio) : TAIL_MS.lo;
  // The rate is a trailing mean (it lags the dying momentum): short of it.
  return 0.7 * view.rate * Math.min(TAIL_MS.hi, Math.max(TAIL_MS.lo, tau));
}

/**
 * The row a landing rests on: the next one the way the display goes past
 * the wheel (and what its momentum has to come), never behind the display;
 * at an end Neovim cannot go past, its line.
 */
function landingRow(
  view: ScrollView,
  rowHeight: number,
  momentum: boolean,
  coast = 0,
): number {
  const dir = view.dir;
  const wheel =
    view.want + dir * ((momentum ? tailOf(view) : 0) + coast - view.credit);
  const past = dir > 0 ? Math.max(wheel, view.off) : Math.min(wheel, view.off);
  // Where Neovim can rest (a line's start over wrapped lines), else a row.
  let to =
    restAhead(view, aheadOf(past, rowHeight, dir), dir) ??
    aheadOf(past, rowHeight, dir);
  if (view.stuck === dir && dir * to > 0) to = 0;
  return dir * (to - view.off) < 0 ? view.off : to;
}

/** Whether the gesture lands now (`LAND_GAP_MS`, `LAND_SPEED`), and how. */
function landsNow(view: ScrollView, now: number): boolean | undefined {
  if (
    view.land ||
    view.landed ||
    view.settled ||
    view.calm ||
    view.glide ||
    view.ease ||
    view.dir === 0
  )
    return undefined;
  if (now - view.wheelAt >= LAND_GAP_MS) return false;
  // Fine events at speed that miss a frame and a half: a finger lifted
  // (`COAST_MS`). The display goes on from its speed now instead of standing
  // the rest of `LAND_GAP_MS` and setting off again; events that still
  // come go into the landing as its momentum.
  if (
    view.size < FINE_PX &&
    view.speed > LAND_SPEED &&
    now - view.wheelAt >= LIFT_GAP_MS
  )
    return false;
  if (view.rate < LAND_SPEED && view.peak.speed >= 3 * LAND_SPEED) return true;
  return undefined;
}

/** A frame of a landing (`ScrollView.land`). */
function landFrame(
  view: ScrollView,
  now: number,
  rowHeight: number,
  textRows: number,
  snap: (v: number) => number,
): ScrollRequest | undefined {
  const landing = view.land;
  if (!landing) return undefined;
  const { lo, hi } = coverage(view);
  if (landing.asking && view.pending === 0) {
    // Its answer never showed: it lands where Neovim is.
    landing.asking = false;
    landing.asked = 0;
    if (landing.curve.to !== 0) landing.curve = retarget(landing.curve, 0, now);
  }
  // Once the display has come to rest on its row (Neovim's answer still
  // to come on a slow link), the last of a momentum is let go: moving on
  // from rest would be a stop and a second move.
  if (landing.momentum && !landingAt(landing.curve, now).done) {
    // The momentum went on further than was thought: it lands further on
    // (asked for once the request out, if one is, is answered).
    const to = landingRow(view, rowHeight, true);
    if (view.dir * (to - landing.curve.to) > 0) {
      landing.curve = retarget(landing.curve, to, now);
      if (!landing.asking) landing.asked = undefined;
    }
  }
  let at = landingAt(landing.curve, now);
  const pos = Math.min(hi, Math.max(lo, at.pos));
  if (pos !== at.pos) {
    // Past what Neovim has drawn yet (a slow link): the display waits at
    // its edge, and the landing goes on from there, from rest, once the
    // rows come — it does not run out meanwhile.
    landing.curve = land(pos, 0, landing.curve.to, now);
    at = { pos, vel: 0, done: false };
  }
  view.off = at.done ? pos : snap(pos);
  view.reach = {
    lo: Math.min(view.reach.lo, view.off),
    hi: Math.max(view.reach.hi, view.off),
  };
  if (view.pending !== 0) return undefined;
  if (landing.asked === undefined) {
    // Neovim to the row the display lands on, as the settling request does
    // (only exactly, the way the display goes).
    landing.asked = landing.curve.to;
    const rows = Math.round(landing.curve.to / rowHeight);
    // Less than a window at a time (so the ghost and the canvas meet): a
    // momentum taken on far ahead is asked for on the way.
    const most = Math.max(1, textRows - 2);
    if (Math.abs(rows) > most) {
      landing.asked = undefined;
      return ask(view, Math.sign(rows) * most, now);
    }
    if (rows !== 0) {
      landing.asking = true;
      return { ...ask(view, rows, now), exact: true, toward: view.dir };
    }
  }
  if (!at.done) return undefined;
  view.land = undefined;
  view.landed = true;
  view.flung = landing.momentum;
  owe(view);
  if (Math.abs(view.off) < 0.5) {
    view.off = 0;
    view.want = 0;
    view.ghost = undefined;
  }
  return undefined;
}

function advance(
  view: ScrollView,
  now: number,
  rowHeight: number,
  textRows: number,
  dpr: number,
): ScrollRequest | undefined {
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  if (view.pending !== 0 && now > view.deadline) view.pending = 0;
  // A landed flick is kept (its last events let go) until the wheel rests.
  if (view.flung && now - view.wheelAt >= WHEEL_IDLE_MS) view.flung = false;
  if (view.open && now - view.wheelAt > RESUME_MS) view.open = false;
  const { lo, hi } = coverage(view);
  // Still catching up with a flick that went past what Neovim has drawn.
  const behind = view.stuck !== view.dir && (view.want < lo || view.want > hi);
  if (view.glide) {
    // Over once it is on `want`, drawn and nothing awaited — or, whatever
    // Neovim does, long after its tick.
    const { end } = view.glide;
    const over =
      end !== undefined &&
      now >= end &&
      view.want >= lo &&
      view.want <= hi &&
      view.pending === 0;
    if (over || now - view.glide.since > GLIDE_LIMIT_MS) view.glide = undefined;
  }
  const momentum = landsNow(view, now);
  if (momentum !== undefined) {
    view.settled = true;
    // Fine events stopping at speed: a finger lifted, its momentum to
    // come (`COAST_MS`).
    // At the wheel's speed (the display's, a frame taking in what came,
    // is uneven, and a glide that caught up with the finger has slowed),
    // a third of the window at most.
    const coast =
      !momentum && view.size < FINE_PX && view.speed > LAND_SPEED
        ? Math.min(view.speed * COAST_MS, (textRows * rowHeight) / 3)
        : 0;
    // From the frame before, where the display is: this frame already
    // moves on, at the speed it had.
    view.land = {
      curve: land(
        view.off,
        view.vel,
        landingRow(view, rowHeight, momentum, coast),
        Math.min(now, Math.max(now - FRAME_MS, view.seen?.at ?? now)),
      ),
      momentum,
      asking: false,
    };
  }
  if (view.land) return landFrame(view, now, rowHeight, textRows, snap);
  if (
    !view.landed &&
    (now - view.wheelAt < WHEEL_IDLE_MS || behind || view.glide)
  ) {
    const to = Math.min(hi, Math.max(lo, view.want));
    // A tick glides to its line; a swipe's pixels are followed as they come.
    // The glide goes as far as is drawn: whenever that changes (the next
    // notch, Neovim's rows coming), it is taken on from where the display
    // was last frame and how fast it went, at that speed or faster
    // (`glideOn`) — never a curve started again from rest, nor one whose
    // end jumped mid-way (the stall and surge of notches in succession).
    // Never outside what the canvas and the ghost cover.
    const g = view.glide;
    if (g && g.curve.to !== to) {
      const then = Math.min(
        now,
        Math.max(now - FRAME_MS, view.seen?.at ?? now),
      );
      const vel = g.curve.ms > 0 ? landingAt(g.curve, then).vel : g.vel;
      // The tick's line moves from this frame: `GLIDE_MS` from here.
      if (g.end === undefined && to !== view.off) g.end = then + GLIDE_MS;
      const ms = g.end === undefined ? GLIDE_MS : g.end - then;
      g.curve = glideOn(view.off, vel, to, then, Math.max(FRAME_MS, ms));
    }
    const glided = g ? landingAt(g.curve, now).pos : to;
    const off = snap(Math.min(hi, Math.max(lo, glided)));
    // Never back while the wheel goes on: a landing's request answered
    // after the wheel took over (Neovim brought back behind the display)
    // narrows what is drawn ahead; the display waits where it is, which the
    // ghost covers, until the rows come.
    const on = view.dir * (view.want - view.off) >= 0;
    view.off = on && view.dir * (off - view.off) < 0 ? view.off : off;
    view.reach = {
      lo: Math.min(view.reach.lo, view.off),
      hi: Math.max(view.reach.hi, view.off),
    };
    if (view.pending !== 0 || view.stuck === view.dir) return undefined;
    // Keep Neovim ahead of where the wheel wants the display: a line, or
    // twice as far as the wheel goes while Neovim answers and the frame
    // that draws it, whichever is more (a flick slows down, it does not
    // speed up: twice is room for the round trip's jitter); by less than a
    // window at a time (so the ghost and the canvas meet).
    // A tick's glide goes to a line it knows: Neovim is asked for that
    // line and no further, or it would be led past the window and the
    // display would jump to it.
    const lead =
      view.glide && !view.glide.fed
        ? 0
        : Math.max(rowHeight, view.speed * (view.rtt + FRAME_MS) * 2);
    // Nor so far that the display would be a window or more behind
    // Neovim's new view (it would jump there, `shifted`): a fast run of
    // notches is asked for as the display goes.
    const room = Math.floor(textRows - 2 + (view.dir * view.off) / rowHeight);
    const most = Math.max(1, Math.min(textRows - 2, room));
    if (view.dir > 0 && view.want > -lead) {
      const lines = Math.ceil((view.want + lead) / rowHeight);
      return ask(view, Math.min(most, Math.max(1, lines)), now);
    }
    if (view.dir < 0 && view.want < lead) {
      const lines = Math.ceil((lead - view.want) / rowHeight);
      return ask(view, -Math.min(most, Math.max(1, lines)), now);
    }
    return undefined;
  }
  if (view.pending !== 0) return undefined;
  // At rest: Neovim to the next whole line the way the display was going
  // (`restLines`), then the display onto it — on, never back.
  const lines = restLines(view.off, rowHeight, view.dir);
  if (lines !== 0 && !view.settled) {
    view.settled = true;
    view.want = view.off;
    return { ...ask(view, lines, now), exact: true, toward: view.dir };
  }
  view.want = 0;
  if (view.off === 0) {
    view.ghost = undefined;
    view.ease = undefined;
    return undefined;
  }
  view.ease ??= glideOn(view.off, view.vel, 0, now, view.easeMs);
  const eased = landingAt(view.ease, now);
  view.off = eased.done ? 0 : snap(eased.pos);
  if (view.off === 0) {
    view.ghost = undefined;
    view.ease = undefined;
  }
  return undefined;
}

/**
 * The lines Neovim is brought at rest, for a display `off` pixels from its
 * line that was moving `dir`: the next whole line that way, so the display
 * eases on to it and never back. Settled on the nearest line, a wheel that
 * stopped past one by less than half a line went back to it (7 px back at
 * the end of a fast burst, in the stability suite's motion checks). Less
 * than a pixel is the line it is on.
 */
export function restLines(off: number, rowHeight: number, dir: number): number {
  if (Math.abs(off) < 1) return 0;
  if (dir > 0) return Math.ceil(off / rowHeight - 1e-9);
  if (dir < 0) return Math.floor(off / rowHeight + 1e-9);
  return Math.round(off / rowHeight);
}

function ask(view: ScrollView, rows: number, now: number): ScrollRequest {
  view.pending = Math.sign(rows);
  view.pendingAt = now;
  view.deadline = Infinity;
  view.seq += 1;
  return { rows, exact: false };
}

/**
 * Asks Neovim to scroll window `win` by `n` screen rows (down positive):
 * in Normal mode, by `<C-e>`/`<C-y>` in the window, as the wheel scrolls
 * it, current window unchanged — one at a time, until the view moved that
 * many rows (`nvim_win_text_height`: a wrapped line moves by all its rows
 * at once, unless 'smoothscroll'; filler and virtual lines a row each);
 * only as near as whole lines allow when `exact_only` (the settling
 * request: Neovim to the line nearest the display). Anywhere else —
 * Insert, Visual, a terminal, a mapped wheel, `mouse` off — Neovim's own
 * wheel at the pointer, unless only the settling request would go. Answers
 * `{ code, bound, went, rests }`: code 1 (scrolled), 0 (could not: an end
 * of the buffer), 2 (the wheel was sent; its scroll shows in the redraw)
 * or -1 (nothing sent); bound, the other windows `scrollbind` moves with
 * it; in Normal mode, the rows the view went and the rows near it, from
 * its new top, it can rest on (`heard`).
 *
 * The cursor ends where Neovim's own wheel leaves it: on its line, unless
 * the view left it behind (then the nearest line in view, `scrolloff`
 * kept), and once pushed it stays pushed. Neovim is led past the display,
 * so its view pushes the cursor further than the display went: the cursor
 * the wheel alone would leave is kept here, pushed by the furthest the
 * display went each way (`lo`, `hi`: from Neovim's view, in rows) as each
 * request comes, and put back at every exact request (the settling one).
 */
export const SCROLL_LUA = `
local win, n, grid, row, col, exact_only, lo, hi, toward = ...
local m = vim.api.nvim_get_mode()
local bound = {}
if vim.api.nvim_win_is_valid(win) and vim.wo[win].scrollbind then
  for _, w in ipairs(vim.api.nvim_tabpage_list_wins(vim.api.nvim_win_get_tabpage(win))) do
    if w ~= win and vim.wo[w].scrollbind then table.insert(bound, w) end
  end
end
local key = n > 0 and '<ScrollWheelDown>' or '<ScrollWheelUp>'
if m.mode == 'n' and not m.blocking and vim.o.mouse ~= ''
  and vim.api.nvim_win_is_valid(win) and vim.fn.maparg(key, 'n') == '' then
  local G = package.loaded['devhub_gui'] or {}
  G._wheel = G._wheel or {}
  local changed, went, rests = false, 0, nil
  vim.api.nvim_win_call(win, function()
    local a = vim.fn.winsaveview()
    local kept = G._wheel[win]
    if not kept or kept.lnum ~= a.lnum or kept.col ~= a.col then
      kept = { line = a.lnum, curswant = a.curswant }
    end
    local last = vim.fn.line('$')
    local so = vim.wo.scrolloff >= 0 and vim.wo.scrolloff or vim.o.scrolloff
    -- The cursor kept within a view from top to bottom, as the wheel does.
    local function within(top, bottom)
      top, bottom = math.max(1, top), math.min(last, bottom)
      local lo = top == 1 and 1 or math.min(bottom, top + so)
      local hi = bottom == last and bottom or math.max(lo, bottom - so)
      return math.max(lo, math.min(hi, kept.line))
    end
    -- Rows of lines from..to, their fill included.
    local function height(from, to)
      if to < from then return 0 end
      return vim.api.nvim_win_text_height(0, { start_row = from - 1, end_row = to - 1 }).all
    end
    -- How far down a view's top is in its topline's block: the fill not
    -- shown, and the rows 'smoothscroll' skipped.
    local function into(v)
      local own = vim.api.nvim_win_text_height(0, { start_row = v.topline - 1, end_row = v.topline - 1 })
      local skipped = 0
      if (v.skipcol or 0) > 0 then
        skipped = own.all - own.fill - vim.api.nvim_win_text_height(0,
          { start_row = v.topline - 1, end_row = v.topline - 1, start_vcol = v.skipcol }).all
      end
      return own.fill - v.topfill + skipped
    end
    local function moved(from, to)
      if from.topline == to.topline then return into(to) - into(from) end
      local sign = 1
      if to.topline < from.topline then from, to, sign = to, from, -1 end
      return sign * (height(from.topline, to.topline - 1) + into(to) - into(from))
    end
    -- The line at row r from the top of view v (a wrapped line, a fold, a
    -- filler row: as many rows as they take).
    local function line_at(v, r)
      local l, acc = v.topline, -into(v)
      for _ = 1, 1000 do
        if r >= 0 then
          local h = height(l, l)
          if acc + h > r or l >= last then return l end
          acc, l = acc + h, l + 1
        else
          if l <= 1 then return 1 end
          l = l - 1
          acc = acc - height(l, l)
          if acc <= r then return l end
        end
      end
      return l
    end
    -- The lines the display showed at least partly, the furthest it went
    -- each way (a line half in view does not push: where it rests decides).
    kept.line = within(line_at(a, math.floor(hi or 0)),
      line_at(a, vim.api.nvim_win_get_height(0) - 1 + math.ceil(lo or 0)))
    -- A line taller than the window would go by all its rows at once:
    -- 'smoothscroll' (a row at a time, skipcol) while the view is in one.
    -- The person's own value (off) comes back once the view is out of it
    -- (here, or on WinScrolled), before the buffer leaves the window (or
    -- the window is left for another buffer: Neovim keeps a window's
    -- options with the buffer), and in a window split from this one.
    G._sms = G._sms or {}
    local function own_rows(l)
      local h = vim.api.nvim_win_text_height(0, { start_row = l - 1, end_row = l - 1 })
      return h.all - h.fill
    end
    local function restore()
      G._sms[win] = nil
      pcall(vim.api.nvim_del_augroup_by_name, 'devhub_smoothscroll_' .. win)
      if vim.api.nvim_win_is_valid(win) then
        vim.api.nvim_win_call(win, function() vim.cmd('noautocmd setlocal nosmoothscroll') end)
      end
    end
    local function smooth_if_tall(v)
      local edge = (n > 0 or (v.skipcol or 0) > 0) and v.topline or v.topline - 1
      if G._sms[win] or not vim.wo.wrap or vim.wo.smoothscroll
        or edge < 1 or own_rows(edge) < vim.api.nvim_win_get_height(0) - 1 then
        return
      end
      G._sms[win] = true
      vim.cmd('noautocmd setlocal smoothscroll')
      local group = vim.api.nvim_create_augroup('devhub_smoothscroll_' .. win, { clear = true })
      vim.api.nvim_create_autocmd('WinScrolled', { group = group, pattern = tostring(win),
        callback = function()
          if not vim.api.nvim_win_is_valid(win)
            or vim.api.nvim_win_call(win, function() return vim.fn.winsaveview().skipcol end) == 0 then
            restore()
          end
        end })
      vim.api.nvim_create_autocmd('BufLeave', { group = group, callback = function()
        if vim.api.nvim_get_current_win() == win then restore() end
      end })
      vim.api.nvim_create_autocmd('WinNew', { group = group, callback = function()
        if vim.fn.win_getid(vim.fn.winnr('#')) == win then
          vim.cmd('noautocmd setlocal nosmoothscroll')
        end
      end })
      vim.api.nvim_create_autocmd('WinClosed', { group = group, pattern = tostring(win),
        callback = function() G._sms[win] = nil; pcall(vim.api.nvim_del_augroup_by_name, 'devhub_smoothscroll_' .. win) end })
    end
    local step = n > 0 and '\\5' or '\\25'
    local rows, done, view = math.abs(n), 0, a
    for _ = 1, 400 do
      if done >= rows then break end
      smooth_if_tall(view)
      vim.cmd('normal! ' .. step)
      local v = vim.fn.winsaveview()
      local d = math.abs(moved(view, v))
      if d == 0 then break end
      if exact_only and done + d > rows then
        -- Past the display. Asked back against the way the display was
        -- going (\`toward\`), never past it: the display would have to go
        -- back to meet it. With it, past is where the display goes on to.
        -- Neither way, the nearer.
        local back
        if toward and toward ~= 0 then back = (n > 0) ~= (toward > 0)
        else back = done + d - rows > rows - done end
        if back then
          vim.cmd('normal! ' .. (n > 0 and '\\25' or '\\5'))
          break
        end
      end
      done, view = done + d, v
    end
    local b = vim.fn.winsaveview()
    if G._sms[win] and (b.skipcol or 0) == 0 then restore() end
    changed = a.topline ~= b.topline or a.topfill ~= b.topfill
      or (a.skipcol or 0) ~= (b.skipcol or 0)
    if exact_only then
      local want = within(vim.fn.line('w0'), vim.fn.line('w$'))
      kept.line = want
      if want ~= b.lnum and vim.fn.foldclosed(want) == -1 then
        vim.fn.cursor(want, 1)
        if kept.curswant == vim.v.maxcol then vim.cmd('normal! $')
        elseif kept.curswant > 0 then vim.cmd('normal! ' .. (kept.curswant + 1) .. '|') end
      end
    end
    local c = vim.fn.winsaveview()
    G._wheel[win] = { line = kept.line, curswant = kept.curswant, lnum = c.lnum, col = c.col }
    -- How far the view went, and the rows it can rest on near it: from
    -- its top, two windows each way, as <C-e>/<C-y> leave it — a line's
    -- start (a wrapped line's rows are not, a closed fold is one row),
    -- each filler or virtual row above a line, and every row of a line
    -- taller than the window (or everywhere with 'smoothscroll': true).
    went = moved(a, c)
    if vim.wo.smoothscroll then
      rests = true
    else
      rests = {}
      local h = vim.api.nvim_win_get_height(0)
      local span = 2 * h
      local function block(l)
        local s, e = l, l
        local fs = vim.fn.foldclosed(l)
        if fs ~= -1 then s, e = fs, vim.fn.foldclosedend(l) end
        local all = vim.api.nvim_win_text_height(0, { start_row = s - 1, end_row = e - 1 }).all
        local fill = vim.api.nvim_win_text_height(0, { start_row = s - 1, end_row = s - 1 }).fill
        return s, e, all, fill
      end
      local function add(start, all, fill)
        for i = 0, fill do rests[#rests + 1] = start + i end
        if all - fill >= h - 1 then
          for i = fill + 1, all - 1 do rests[#rests + 1] = start + i end
        end
      end
      local s0 = block(c.topline)
      local top = -into(c)
      local l, r = s0, top
      while l <= last and r <= span do
        local _, e, all, fill = block(l)
        add(r, all, fill)
        r, l = r + all, e + 1
      end
      l, r = s0 - 1, top
      while l >= 1 and r > -span do
        local s, _, all, fill = block(l)
        r = r - all
        add(r, all, fill)
        l = s - 1
      end
    end
  end)
  return { changed and 1 or 0, bound, went, rests }
end
if exact_only then return { -1, bound } end
vim.api.nvim_input_mouse('wheel', n > 0 and 'down' or 'up', '', grid, row, col)
return { 2, bound }
`;
