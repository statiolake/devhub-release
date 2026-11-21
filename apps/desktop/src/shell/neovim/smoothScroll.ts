/**
 * Pixel scrolling of a window, as Neovide scrolls: only what Neovim drew
 * is animated.
 *
 * Each window has a *display position* `off`, in pixels from the `topline`
 * Neovim last drew (down positive). When Neovim scrolls the window's grid
 * (`win_viewport`'s `scroll_delta`), what was on screen is kept as a
 * snapshot (the *ghost*, `GridPainter`'s canvas of the window's text area
 * as it was displayed); everything is then measured from the new `topline`,
 * so the display stands where it was, the new grid moved back by the rows
 * it scrolled with the ghost beside it, and the display glides to rest at
 * 0 (`GLIDE_MS`, fastest first: `../landing.ts`'s `glideOn`, taken on at
 * the speed it has). Every scroll is this — the wheel's, `<C-d>`, `gg`, a
 * search, `zz` — and the snapshot is the only thing drawn besides Neovim's
 * grid: rows neither covers are the window's background, never anything
 * fetched. A jump further than the window is tall is drawn as one window's
 * slide (`shifted`): the snapshot put right beside the new grid, the two
 * sliding through exactly one window's height — never through rows that
 * were not drawn.
 *
 * The wheel works in two modes, picked from its speed (px/ms over the last
 * `RATE_MS`) against `FastScroll.speed`, with hysteresis (`SLOW_RATIO`), at
 * every event, so a drag or a momentum flips between them any number of
 * times:
 *
 * - *Slow* (precise): the display follows the wheel pixel for pixel; each
 *   line the wheel's place goes into (the next whole line the way it goes,
 *   `aheadOf`) is sent to Neovim at once, one request out at a time. Neovim
 *   is so a line ahead: the row coming in at the edge is its for the round
 *   trip; the row going back comes from the snapshot. Coming from a glide,
 *   the display is caught up with the wheel exponentially (`CATCH_MS`):
 *   from where it is, at once, no jump.
 * - *Fast*: the wheel's lines are sent to Neovim at once (coalesced while a
 *   request is out) and the display glides on what Neovim draws, as far as
 *   is drawn, retargeted from where and how fast it is at each new grid.
 *
 * A trackpad's momentum is the shared model's (`../wheelMomentum.ts`):
 * its pixels are blended onto the line it is predicted to stop on, the
 * display follows them on a spring (`FOLLOW_MS`, continuous in velocity),
 * and the lines up to that landing are sent ahead, so the display arrives
 * on a line Neovim already shows as the momentum ends. When the wheel
 * stops otherwise (`END_MS` without an event) it settles, on that spring
 * from the speed it had: on the next whole line the way it went, which is
 * where Neovim already is. At rest the
 * display is Neovim's grid, exactly. Nothing is asked of Neovim but the
 * scroll (`SCROLL_LUA`), and nothing per frame.
 *
 * This file is the arithmetic, pure and unit-tested; the painter keeps the
 * ghosts and draws, the editor sends the requests.
 */

import { glideOn, landingAt, moved, type Landing } from "../landing";
import { WheelMomentum, aheadOf } from "../wheelMomentum";

/** How long a key's scroll in a `gui.document` eases (`documentMotion.ts`). */
export const EASE_MS = 90;

/**
 * How long a grid's scroll glides to rest (a key's, the wheel's fast mode,
 * the settle, a tmux pane's copy-mode shift): VS Code's smooth wheel scroll
 * is 125 ms. On the ease-out cubic it is half way in 25 ms and 90% in 65.
 */
export const GLIDE_MS = 120;

/** A frame, at 60 Hz. */
const FRAME_MS = 16;

/** How long after the last wheel event a scroll is still the wheel's. */
export const WHEEL_IDLE_MS = 110;

/**
 * How long without a wheel event the gesture has stopped and settles:
 * longer than a trackpad's events are apart (8–17 ms, two frames when the
 * page is busy), shorter than a pause.
 */
export const END_MS = 50;

/**
 * A pause this long ends the wheel's gesture for its momentum model: a
 * Mac's momentum comes tens of ms to more than 100 ms after the lift, and
 * is the same gesture's.
 */
const GESTURE_GAP_MS = 200;

/** A finer event than this (px) is a trackpad's, its tail blended (`WheelMomentum.bias`). */
const FINE_PX = 50;

/**
 * How quickly the display follows the wheel's momentum and settles (ms, a
 * critically damped spring's time constant): its velocity never jumps.
 */
export const FOLLOW_MS = 22;

/** Fast mode is left under this share of its speed (hysteresis). */
export const SLOW_RATIO = 0.6;

/** How fast the slow mode's display catches up with the wheel (ms, exponential). */
export const CATCH_MS = 40;

/**
 * How far past what Neovim drew a fast wheel's glide may go, at most, for
 * the round trip of the rows it asked for (background until they come).
 */
export const LEAD_ROWS = 2;

/** A request with no answer is given up after this (ms). */
const REQUEST_TIMEOUT_MS = 1000;

/** Rows Neovim said it scrolled that never showed are forgotten after this (ms). */
const SCROLLED_TIMEOUT_MS = 500;

/**
 * When the wheel is fast (`[appearance] editor_fast_scroll_speed`): over
 * `speed` lines a second.
 */
export interface FastScroll {
  readonly speed: number;
}

export const DEFAULT_FAST_SCROLL: FastScroll = { speed: 60 };

/** One window's display, in pixels from Neovim's drawn `topline` (down positive). */
export interface ScrollView {
  /** Where the display is. */
  off: number;
  /** Where the wheel wants it. */
  want: number;
  /** The snapshot's place, when there is one. */
  ghost: number | undefined;
  /** The display's glide (to rest, or on what is drawn). */
  glide: Landing | undefined;
  /** The wheel's mode: fast (glides on Neovim's scrolls) or slow (follows the wheel). */
  fast: boolean;
  /** When fast (`FastScroll`). */
  threshold: FastScroll;
  /** Rows asked of Neovim that its grid has not shown yet (signed). */
  pending: number;
  /** The rows of the request out (0: none), and when it went. */
  asked: number;
  askedAt: number;
  /** A direction Neovim could not go when asked (the buffer's end). */
  stuck: number;
  /**
   * Neovim answered with its own wheel (not Normal mode): the rest of the
   * gesture is Neovim's, in line steps (`GridPainter.wheel`).
   */
  native: boolean;
  /** The last wheel event: its time and direction. */
  wheelAt: number;
  dir: number;
  /** The wheel's motion: its speed, momentum and predicted stop (shared with tmux). */
  motion: WheelMomentum;
  /**
   * The display follows the wheel on a spring (its momentum, the settle):
   * where it is (unrounded) and its velocity (px/ms), continuous from whatever moved it before.
   */
  follow: { pos: number; vel: number } | undefined;
  /** The gesture has settled (or there was none). */
  settled: boolean;
  /** Reduce Motion: the wheel's own movement only, no glides. */
  calm: boolean;
  /** How fast the display moves (px/ms, smoothed over frames), and where it was last frame. */
  vel: number;
  seen: { off: number; at: number } | undefined;
}

export function newScrollView(threshold = DEFAULT_FAST_SCROLL): ScrollView {
  return {
    off: 0,
    want: 0,
    ghost: undefined,
    glide: undefined,
    fast: false,
    threshold,
    pending: 0,
    asked: 0,
    askedAt: 0,
    stuck: 0,
    native: false,
    wheelAt: -Infinity,
    dir: 0,
    motion: new WheelMomentum(),
    follow: undefined,
    settled: true,
    calm: false,
    vel: 0,
    seen: undefined,
  };
}

/** Whether a view shows anything but Neovim's grid as it is. */
export function isActive(view: ScrollView): boolean {
  return (
    view.off !== 0 ||
    view.want !== 0 ||
    view.glide !== undefined ||
    view.pending !== 0 ||
    view.asked !== 0 ||
    view.follow !== undefined ||
    !view.settled
  );
}

/** The display positions Neovim's grid and the snapshot cover together. */
export function coverage(view: ScrollView): { lo: number; hi: number } {
  const g = view.ghost ?? 0;
  return { lo: Math.min(0, g), hi: Math.max(0, g) };
}

/** Where the display is at `now`, and how fast it goes. */
function at(view: ScrollView, now: number): { pos: number; vel: number } {
  if (view.follow) return { pos: view.follow.pos, vel: view.follow.vel };
  if (!view.glide) return { pos: view.off, vel: view.vel };
  const { pos, vel } = landingAt(view.glide, now);
  return { pos, vel };
}

/**
 * Neovim scrolled the window `rows` screen rows (down positive). The
 * caller has just taken the snapshot of the display as it is (at `off`);
 * everything is now measured from the new `topline`. The rows the wheel
 * asked for are the wheel's (its place stays on its text); the rest are
 * Neovim's own (a key's): the wheel's place moves with them.
 *
 * A jump further than the text area is tall (`gg`, `G`, a far search) has
 * nothing between the snapshot and the new grid: it is drawn as a slide of
 * one window, the snapshot right beside the new grid.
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
  const led =
    Math.sign(rows) === Math.sign(view.pending)
      ? Math.sign(rows) * Math.min(Math.abs(rows), Math.abs(view.pending))
      : 0;
  view.pending -= led;
  let d = rows * rowHeight;
  // The snapshot is of the display as it was drawn (`off`).
  let ghost = view.off - d;
  // Never further than one window from the new grid.
  const cap = Math.max(rowHeight, textHeight);
  if (Math.abs(ghost) > cap) {
    const c = ghost - Math.sign(ghost) * cap;
    ghost -= c;
    d += c;
  }
  view.off = pos - d;
  view.ghost = ghost;
  view.want -= led * rowHeight;
  if (view.seen) view.seen = { ...view.seen, off: view.seen.off - d };
  // The wheel following the hand (slow) catches up by itself; anything
  // else glides on from where it is at the speed it has.
  if (view.follow) {
    view.glide = undefined;
    view.follow.pos = view.off;
  } else if (liveSlow(view, now)) {
    view.glide = undefined;
    view.vel = vel;
  } else {
    const glide = view.glide ? moved(view.glide, -d) : undefined;
    view.glide = glide;
    glideTo(view, target(view), now, vel, view.calm ? 0 : glideMs);
  }
}

/** The wheel is going, in its slow mode. */
function liveSlow(view: ScrollView, now: number): boolean {
  return (
    !view.settled && !view.fast && !view.follow && now - view.wheelAt < END_MS
  );
}

/**
 * Where a glide goes: the wheel's place, as far as is drawn — but never
 * back from where the display already is (it waits there for Neovim).
 */
function target(view: ScrollView, rowHeight = 0): number {
  const { lo: l, hi: h } = coverage(view);
  // A fast wheel goes on into the rows it sent Neovim for (`LEAD_ROWS`):
  // it keeps moving for the round trip instead of standing at the edge.
  const lead = view.fast && !view.settled ? LEAD_ROWS * rowHeight : 0;
  const lo = l - (view.dir < 0 ? lead : 0);
  const hi = h + (view.dir > 0 ? lead : 0);
  return Math.min(
    Math.max(hi, view.off),
    Math.max(Math.min(lo, view.off), view.want),
  );
}

function glideTo(
  view: ScrollView,
  to: number,
  now: number,
  vel: number,
  ms: number,
): void {
  if (view.glide && view.glide.to === to) return;
  if (ms <= 0 || Math.abs(to - view.off) < 0.01) {
    view.off = to;
    view.glide = undefined;
    return;
  }
  // From rest, it sets off as of the frame before: the frame it comes in
  // already moves.
  const start = view.glide ? now : now - FRAME_MS;
  const glide = glideOn(view.off, vel, to, start, ms);
  view.glide = glide;
  view.off = landingAt(glide, now).pos;
}

/**
 * The wheel moved `dy` pixels (down positive). `motion` false (Reduce
 * Motion): the display follows the wheel and settles without a glide.
 */
export function wheeled(
  view: ScrollView,
  dy: number,
  now: number,
  rowHeight: number,
  motion = true,
): void {
  if (dy === 0) return;
  const dir = Math.sign(dy);
  const fresh = now - view.wheelAt >= END_MS || view.settled;
  if (fresh) view.native = false;
  view.motion.feed(
    dy,
    now,
    dir !== view.dir || now - view.wheelAt >= GESTURE_GAP_MS,
  );
  if (dir !== view.stuck) view.stuck = 0;
  view.calm = !motion;
  view.wheelAt = now;
  view.dir = dir;
  view.settled = false;
  if (view.stuck === dir) return;
  const speed = (view.threshold.speed * rowHeight) / 1000;
  const wasFast = view.fast;
  const rate = view.motion.rate;
  if (!motion) view.fast = false;
  else if (rate > speed) view.fast = true;
  else if (rate < speed * SLOW_RATIO) view.fast = false;
  const { pos, vel } = at(view, now);
  // A trackpad's momentum: its pixels are blended onto the line it is
  // predicted to stop on (`WheelMomentum.bias`), and the display follows
  // them on a spring, from where and how fast it is, onto that line.
  const momentum = motion && view.motion.momentum && Math.abs(dy) < FINE_PX;
  if (momentum) dy = view.motion.bias(view.want, dy, rowHeight);
  view.want += dy;
  if (momentum) {
    view.off = pos;
    view.glide = undefined;
    view.follow ??= { pos, vel };
  } else if (view.fast) {
    view.follow = undefined;
    if (!wasFast) {
      view.off = pos;
      view.glide = undefined;
      view.vel = vel;
    }
  } else {
    // Following the wheel: from where the display is, by the wheel's pixels.
    view.follow = undefined;
    view.off = pos + dy;
    view.glide = undefined;
    if (wasFast || fresh) view.vel = vel;
  }
}

/**
 * A request answered (`SCROLL_LUA`'s code): 1 scrolled (its redraw is on
 * the way) by `went` rows, 0 could not (an end of the buffer), 2 Neovim's
 * own wheel sent (not Normal mode: the gesture is Neovim's from here).
 */
export function replied(
  view: ScrollView,
  code: number,
  went: number | undefined,
  rowHeight: number,
  now: number,
): void {
  const asked = view.asked;
  if (asked === 0) return;
  view.asked = 0;
  const dir = Math.sign(asked);
  const rows = code === 1 ? (went ?? asked) : 0;
  view.pending += rows - asked;
  if (code === 2) {
    view.native = true;
    view.want = view.off;
    return;
  }
  if (rows * dir < Math.abs(asked)) {
    // Neovim went short (the buffer's end): the wheel goes no further.
    view.stuck = dir;
    const end = view.pending * rowHeight;
    view.want = dir > 0 ? Math.min(view.want, end) : Math.max(view.want, end);
    if (!liveSlow(view, now))
      glideTo(view, target(view), now, view.vel, view.calm ? 0 : GLIDE_MS);
  } else {
    view.stuck = 0;
  }
}

/** What a frame asks of Neovim: rows to scroll. */
export interface ScrollRequest {
  readonly rows: number;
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
  void textRows;
  const last = view.seen?.at ?? now;
  const dt = Math.max(0, now - last);
  // The gesture stopped: it settles on the next whole line the way it
  // went, which is where Neovim was sent.
  if (!view.settled && now - view.wheelAt >= END_MS) {
    // From where and how fast the display is: a momentum's spring goes on
    // (it is on the line already, or all but), anything else is taken on
    // at its own speed — no fresh ease.
    const { pos, vel } = at(view, now);
    const moving = view.glide ? landingAt(view.glide, now).vel : vel;
    view.settled = true;
    view.fast = false;
    if (!view.native)
      view.want = aheadOf(
        view.want,
        rowHeight,
        view.stuck === view.dir ? 0 : view.dir,
      );
    else view.want = 0;
    if (!view.calm && !view.native) {
      view.off = pos;
      view.glide = undefined;
      view.follow ??= { pos, vel: moving };
    }
  }
  if (view.follow) {
    view.glide = undefined;
    follow(view, view.follow, target(view, rowHeight), dt);
  } else if (liveSlow(view, now)) {
    view.glide = undefined;
    if (!view.calm && dt > 0)
      view.off += (view.want - view.off) * (1 - Math.exp(-dt / CATCH_MS));
    if (view.calm) view.off = view.want;
  } else {
    const { pos, vel } = at(view, now);
    view.off = pos;
    if (view.glide && landingAt(view.glide, now).done) view.glide = undefined;
    glideTo(
      view,
      target(view, rowHeight),
      now,
      view.glide ? landingAt(view.glide, now).vel : vel,
      view.calm ? 0 : GLIDE_MS,
    );
    if (view.glide) view.off = landingAt(view.glide, now).pos;
  }
  // Rows Neovim said it went that never showed: forgotten.
  if (
    view.asked === 0 &&
    view.pending !== 0 &&
    now - view.askedAt > SCROLLED_TIMEOUT_MS
  ) {
    view.pending = 0;
  }
  if (view.asked !== 0 && now - view.askedAt > REQUEST_TIMEOUT_MS)
    view.asked = 0;
  // At rest on Neovim's grid: exactly it.
  if (
    view.settled &&
    !view.glide &&
    !view.follow &&
    view.pending === 0 &&
    view.asked === 0 &&
    Math.abs(view.off - view.want) < 0.5
  ) {
    view.off = view.want = Math.round(view.want / rowHeight) * rowHeight || 0;
    if (view.off === 0) view.ghost = undefined;
  }
  if (view.follow) view.vel = view.follow.vel;
  else if (view.seen && now > view.seen.at) {
    const v = (view.off - view.seen.off) / (now - view.seen.at);
    view.vel = 0.5 * view.vel + 0.5 * v;
  }
  view.seen = { off: view.off, at: now };
  const request = ask(view, rowHeight, now);
  view.off = Math.round(view.off * dpr) / dpr;
  return request;
}

/**
 * One frame of the display's spring onto `to` (critically damped, exact
 * over `dt`): its velocity is continuous whatever moved it before, and it
 * never passes `to` — a display coming in too fast for the way left is
 * stiffened to arrive at rest, not overshoot.
 */
function follow(
  view: ScrollView,
  spring: { pos: number; vel: number },
  to: number,
  dt: number,
): void {
  const x0 = spring.pos - to;
  const v0 = spring.vel;
  if (Math.abs(x0) < 0.05 && Math.abs(v0) < 0.002) {
    view.off = to;
    view.follow = undefined;
    return;
  }
  let w = 1 / FOLLOW_MS;
  // Toward `to`: stiff enough to stop on it (v ≤ ω·|x|).
  if (x0 !== 0 && Math.sign(v0) === -Math.sign(x0))
    w = Math.max(w, Math.abs(v0 / x0));
  const e = Math.exp(-w * dt);
  const c = v0 + w * x0;
  let x = (x0 + c * dt) * e;
  let v = (v0 - w * c * dt) * e;
  if (x0 !== 0 && Math.sign(x) === -Math.sign(x0)) {
    x = 0;
    v = 0;
  }
  spring.pos = to + x;
  spring.vel = v;
  view.off = spring.pos;
}

/** The wheel's lines Neovim is not at yet, sent once nothing is out. */
function ask(
  view: ScrollView,
  rowHeight: number,
  now: number,
): ScrollRequest | undefined {
  if (view.asked !== 0 || view.native || view.dir === 0) return undefined;
  if (view.settled && view.wheelAt === -Infinity) return undefined;
  // A momentum's lines are asked for up to where it is predicted to stop
  // (`WheelMomentum.landing`): Neovim is there before the display is.
  // Settled, Neovim is put where the display stopped, even back (a
  // momentum that stopped short of its prediction).
  // At most `LEAD_ROWS` past the wheel: the landing is asked for as the
  // momentum comes within reach of it.
  const momentum = !view.settled && view.motion.momentum;
  const ahead = aheadOf(view.want, rowHeight, view.dir);
  const line =
    (momentum
      ? view.dir *
        Math.min(
          view.dir * view.motion.landing(view.want, rowHeight),
          view.dir * ahead + LEAD_ROWS * rowHeight,
        )
      : ahead) / rowHeight;
  const rows = Math.round(line - view.pending);
  if (
    rows === 0 ||
    (Math.sign(rows) !== view.dir && !view.settled) ||
    view.stuck === Math.sign(rows)
  )
    return undefined;
  view.asked = rows;
  view.askedAt = now;
  view.pending += rows;
  return { rows };
}

/**
 * Asks Neovim to scroll window `win` by `n` screen rows (down positive):
 * in Normal mode, by `<C-e>`/`<C-y>` in the window, as the wheel scrolls
 * it, current window unchanged; anywhere else — Insert, Visual, a terminal,
 * a mapped wheel, `mouse` off — Neovim's own wheel at the pointer. Answers
 * `{ code, bound, went }`: code 1 (scrolled), 0 (could not: an end of the
 * buffer) or 2 (the wheel was sent); bound, the other windows `scrollbind`
 * moves with it; went, the screen rows the view moved (a wrapped line
 * moves by all its rows at once, filler rows count).
 */
export const SCROLL_LUA = `
local win, n, grid, row, col = ...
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
  local went = 0
  vim.api.nvim_win_call(win, function()
    local a = vim.fn.winsaveview()
    vim.cmd('normal! ' .. math.abs(n) .. (n > 0 and '\\5' or '\\25'))
    local b = vim.fn.winsaveview()
    local function fill(v)
      return vim.api.nvim_win_text_height(0, { start_row = v.topline - 1, end_row = v.topline - 1 }).fill - v.topfill
    end
    if a.topline == b.topline then
      went = fill(b) - fill(a)
    else
      local lo, hi, sign = a, b, 1
      if b.topline < a.topline then lo, hi, sign = b, a, -1 end
      went = sign * (vim.api.nvim_win_text_height(0,
        { start_row = lo.topline - 1, end_row = hi.topline - 2 }).all + fill(hi) - fill(lo))
    end
  end)
  return { went ~= 0 and 1 or 0, bound, went }
end
vim.api.nvim_input_mouse('wheel', n > 0 and 'down' or 'up', '', grid, row, col)
return { 2, bound }
`;
