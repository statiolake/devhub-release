import { describe, expect, it } from "vitest";
import { landMaxMs } from "../landing";
import {
  restLines,
  heard,
  EASE_MS,
  COAST_MS,
  GLIDE_MS,
  LAND_GAP_MS,
  WHEEL_IDLE_MS,
  replied,
  coverage,
  isActive,
  newScrollView,
  shifted,
  step,
  wheeled,
  paged,
} from "./smoothScroll";

const CH = 20;
const ROWS = 40;
const TEXT = ROWS * CH;

describe("pixel scrolling", () => {
  it("asks Neovim for a line ahead before the display can move", () => {
    const view = newScrollView();
    wheeled(view, 5, 0);
    const request = step(view, 1, CH, ROWS, 2);
    expect(request?.rows).toBe(2);
    // Nothing below the grid yet: the display waits for Neovim.
    expect(view.off).toBe(0);
    shifted(view, 2, CH, TEXT, 20);
    // The old view is the ghost; the display is where the wheel put it.
    expect(view.ghost).toBe(-40);
    step(view, 21, CH, ROWS, 2);
    expect(view.off).toBe(-35);
    expect(coverage(view)).toEqual({ lo: -40, hi: 0 });
  });

  it("follows the wheel pixel for pixel within what is drawn", () => {
    const view = newScrollView();
    wheeled(view, 5, 0);
    step(view, 0, CH, ROWS, 2);
    shifted(view, 2, CH, TEXT, 10);
    wheeled(view, 3, 16);
    step(view, 16, CH, ROWS, 2);
    expect(view.off).toBe(-32);
    wheeled(view, 3.3, 32);
    step(view, 32, CH, ROWS, 2);
    // Snapped to device pixels (dpr 2).
    expect(view.off).toBe(-28.5);
  });

  it("keeps how far the display went each way, from Neovim's view", () => {
    const view = newScrollView();
    wheeled(view, 5, 0);
    step(view, 0, CH, ROWS, 2);
    shifted(view, 2, CH, TEXT, 10);
    wheeled(view, 30, 16);
    step(view, 16, CH, ROWS, 2);
    // 35px down from where Neovim was: 5px short of its new topline.
    expect(view.reach).toEqual({ lo: -40, hi: -5 });
    wheeled(view, -20, 32);
    step(view, 32, CH, ROWS, 2);
    expect(view.reach).toEqual({ lo: -40, hi: -5 });
    // A new gesture starts from where the display is.
    wheeled(view, 1, 32 + WHEEL_IDLE_MS + 1);
    expect(view.reach).toEqual({ lo: view.off, hi: view.off });
  });

  it("brings Neovim to the next whole line the wheel was going at rest, and lands the display on it", () => {
    const view = newScrollView();
    wheeled(view, 5, 0);
    step(view, 0, CH, ROWS, 2);
    shifted(view, 2, CH, TEXT, 10);
    wheeled(view, 3, 16);
    step(view, 16, CH, ROWS, 2);
    expect(view.off).toBe(-32);
    const rest = 16 + WHEEL_IDLE_MS + 1;
    // 32 px short of the line Neovim is on, going down: Neovim one line
    // back (not two, to the nearest: the display would then go back 8 px
    // against the wheel), and the display on, 12 px, onto it: under way
    // in the frame it is asked in.
    const back = step(view, rest, CH, ROWS, 2);
    expect(back).toEqual({ rows: -1, exact: true, toward: 1 });
    shifted(view, -1, CH, TEXT, rest + 10);
    expect(view.off).toBeGreaterThan(-12);
    expect(view.off).toBeLessThan(0);
    step(view, rest + 11, CH, ROWS, 2);
    expect(view.off).toBeGreaterThan(-12);
    step(view, rest + 11 + landMaxMs(12), CH, ROWS, 2);
    expect(view.off).toBe(0);
    expect(isActive(view)).toBe(false);
  });

  it("eases a key's scroll from the old view without asking anything", () => {
    const view = newScrollView();
    shifted(view, 10, CH, TEXT, 1000);
    expect(view.off).toBe(-200);
    const request = step(view, 1000, CH, ROWS, 2);
    expect(request).toBeUndefined();
    // Already under way on the first frame.
    expect(view.off).toBeGreaterThan(-200);
    step(view, 1000 + EASE_MS, CH, ROWS, 2);
    expect(view.off).toBe(0);
    expect(view.ghost).toBeUndefined();
  });

  it("jumps when Neovim scrolls a whole window or more", () => {
    const view = newScrollView();
    shifted(view, ROWS, CH, TEXT, 0);
    expect(view.off).toBe(0);
    expect(view.ghost).toBeUndefined();
  });

  it("stops at the end of the buffer and turns back at once", () => {
    const view = newScrollView();
    wheeled(view, 30, 0);
    step(view, 0, CH, ROWS, 2);
    replied(view, 0, 0);
    expect(view.stuck).toBe(1);
    expect(view.want).toBe(0);
    wheeled(view, 10, 16);
    expect(step(view, 16, CH, ROWS, 2)).toBeUndefined();
    expect(view.off).toBe(0);
    wheeled(view, -10, 32);
    // As far ahead as the wheel goes in two round trips and a frame
    // (10px a frame, 30ms each way): 58px, and the 10px it asks for.
    expect(step(view, 32, CH, ROWS, 2)?.rows).toBe(-4);
  });

  it("waits for Neovim's answer however long it takes, then for its scroll", () => {
    const view = newScrollView();
    wheeled(view, 5, 0);
    expect(step(view, 0, CH, ROWS, 2)).toBeDefined();
    // A busy Neovim: no second request while the first is unanswered.
    wheeled(view, 5, 90);
    expect(step(view, 400, CH, ROWS, 2)).toBeUndefined();
    // Its own wheel was sent (not Normal mode) and nothing scrolled.
    replied(view, 2, 400);
    wheeled(view, 5, 410);
    expect(step(view, 410, CH, ROWS, 2)).toBeUndefined();
    wheeled(view, 5, 470);
    expect(step(view, 470, CH, ROWS, 2)).toBeDefined();
  });

  it("hears an answer for its own request, not the one asked after it", () => {
    // A request's scroll drawn before its answer came, and the next one
    // asked meanwhile: the late answer's rows to rest on are measured from
    // the view as drawn, and its code is not taken for the next one's.
    const view = newScrollView();
    wheeled(view, 5, 0);
    const first = step(view, 0, CH, ROWS, 2)!;
    const seq = view.seq;
    shifted(view, first.rows, CH, TEXT, 10);
    wheeled(view, 40, 16);
    expect(step(view, 16, CH, ROWS, 2)).toBeDefined();
    heard(view, first.rows, [0, 2, 3], CH, 20, seq);
    expect(view.rests?.at).toEqual([0, 40, 60]);
    replied(view, 0, 20, seq);
    expect(view.pending).toBe(1);
    expect(view.stuck).toBe(0);
    // Its own answer, its scroll not drawn yet: from the view before it.
    heard(view, 3, [0, 1], CH, 30);
    expect(view.rests?.at).toEqual([60, 80]);
  });

  it("asks for as much as a flick needs, less than a window at a time", () => {
    const view = newScrollView();
    wheeled(view, 2000, 0);
    expect(step(view, 0, CH, ROWS, 2)?.rows).toBe(ROWS - 2);
  });
});

/**
 * A Neovim that answers every request in the next frame: the wheel events
 * `[dy, at ms]` given in, frames run until the display rests. Answers the
 * rows Neovim scrolled in all and the display's offset frame by frame
 * (from where it started: up positive, as the text moves).
 */
function run(
  events: readonly (readonly [number, number])[],
  glide = true,
): { rows: number; seen: number[]; rest: number } {
  const view = newScrollView();
  let rows = 0;
  let asked: number | undefined;
  const seen: number[] = [];
  const queue = [...events];
  for (let now = 0; now < 2000; now += 8) {
    while (queue.length > 0 && queue[0][1] <= now) {
      const [dy, at] = queue.shift()!;
      wheeled(view, dy, at, CH, glide);
    }
    if (asked !== undefined) {
      replied(view, 1, now);
      shifted(view, asked, CH, TEXT, now);
      rows += asked;
      asked = undefined;
    }
    const request = step(view, now, CH, ROWS, 2);
    if (request) asked = request.rows;
    seen.push(rows * CH + view.off);
    if (queue.length === 0 && asked === undefined && !isActive(view))
      return { rows, seen, rest: now };
  }
  return { rows, seen, rest: Infinity };
}

describe("a wheel tick", () => {
  it("of a few pixels moves a whole line, gliding there", () => {
    const { rows, seen, rest } = run([[4, 0]]);
    expect(rows).toBe(1);
    expect(seen.at(-1)).toBe(CH);
    // Never back, never past the line: one motion, decelerating.
    for (let i = 1; i < seen.length; i += 1) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
      expect(seen[i]).toBeLessThanOrEqual(CH);
    }
    // Most of the way within the first frames, there by the glide's end.
    const at = (ms: number) => seen[Math.round(ms / 8)] ?? seen.at(-1);
    expect(at(48)).toBeGreaterThan(CH * 0.6);
    expect(at(GLIDE_MS + 16)).toBe(CH);
    expect(rest).toBeLessThanOrEqual(GLIDE_MS + 2 * 16);
  });

  it("of many pixels lands on the nearest whole line, never back", () => {
    // A Linux notch: 120 px, 6 lines at 20 px.
    const { rows, seen } = run([[120, 0]]);
    expect(rows).toBe(6);
    expect(seen.at(-1)).toBe(6 * CH);
    for (let i = 1; i < seen.length; i += 1)
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    const { rows: more } = run([[115, 0]]);
    expect(more).toBe(6);
  });

  it("does not jump ahead while Neovim draws the rows it goes to", () => {
    const { seen } = run([[4, 0]]);
    const first = seen.find((v) => v > 0)!;
    // Its first frame is the curve's first step, not where it would be by
    // the time the rows came.
    expect(first).toBeLessThan(CH * 0.5);
  });

  it("never shows past what is drawn when Neovim scrolls mid-glide", () => {
    // Ticks and swipes either way, Neovim answering each request 8 to 48 ms
    // later: glides are cut by scrolls. A glide's start moves with the
    // scroll, and the curve from there passed through rows that neither
    // the canvas nor the ghost has (a band of background at the top of the
    // window, in the stability suite's motion checks).
    let seed = 1;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let trial = 0; trial < 200; trial += 1) {
      const view = newScrollView();
      const scrolls: { at: number; rows: number }[] = [];
      for (let now = 0; now < 480; now += 8) {
        if (random() < 0.3) {
          const dy = (random() < 0.5 ? -1 : 1) * (random() < 0.5 ? 4 : 40);
          wheeled(view, dy, now, CH);
        }
        while (scrolls.length > 0 && scrolls[0]!.at <= now) {
          replied(view, 1, now);
          shifted(view, scrolls.shift()!.rows, CH, TEXT, now);
        }
        const ask = step(view, now, CH, ROWS, 2);
        if (ask)
          scrolls.push({
            at: now + 8 + Math.floor(random() * 40),
            rows: ask.rows,
          });
        const { lo, hi } = coverage(view);
        expect(view.off).toBeGreaterThanOrEqual(lo);
        expect(view.off).toBeLessThanOrEqual(hi);
      }
    }
  });

  it("at the end of the buffer comes to rest", () => {
    const view = newScrollView();
    wheeled(view, 4, 0, CH);
    step(view, 0, CH, ROWS, 2);
    replied(view, 0, 8);
    let now = 8;
    while (isActive(view) && now < 1000) {
      now += 8;
      step(view, now, CH, ROWS, 2);
    }
    expect(isActive(view)).toBe(false);
    expect(view.off).toBe(0);
  });

  it("up as down", () => {
    expect(run([[-4, 0]]).rows).toBe(-1);
  });

  it("each tick of a slowly turned wheel is a line", () => {
    const { rows, seen } = run([
      [4, 0],
      [4, 80],
      [4, 160],
    ]);
    expect(rows).toBe(3);
    expect(seen.at(-1)).toBe(3 * CH);
  });

  it("a swipe follows its pixels: the first line ahead, then by the pixel", () => {
    // 1.5 px a frame for 50 frames: 75 px, 3.75 lines; at rest the nearest
    // line, 4.
    const events = Array.from({ length: 50 }, (_, i) => [1.5, i * 8] as const);
    const { rows, seen } = run(events);
    expect(rows).toBe(4);
    expect(seen.at(-1)).toBe(4 * CH);
  });

  it("with Reduce Motion it lands on its line at once", () => {
    const { rows, seen } = run([[4, 0]], false);
    expect(rows).toBe(1);
    expect(seen.find((v) => v > 0)).toBe(CH);
  });

  it("settles the way the display was going, never back", () => {
    expect(restLines(7, 15, 1)).toBe(1);
    expect(restLines(-7, 15, -1)).toBe(-1);
    expect(restLines(-32, 20, 1)).toBe(-1);
    expect(restLines(32, 20, -1)).toBe(1);
    expect(restLines(0.4, 15, 1)).toBe(0);
    expect(restLines(9, 15, 0)).toBe(1);
  });
});

/**
 * A Neovim over a buffer whose lines take `heights` rows each (a wrapped
 * line more than one; past them, one each) and whose view can go from row 0
 * to row `last`, answering each request `rtt` ms later as `SCROLL_LUA`
 * does: by whole lines, at least the rows asked; an exact request no
 * further than asked unless that would go back against `toward`. Frames
 * every 16 ms; the display's place (rows scrolled and its offset, down
 * positive) frame by frame.
 */
function glide(
  events: readonly (readonly [number, number])[],
  options: {
    heights?: readonly number[];
    last?: number;
    rtt?: number;
    /** Whether the answers say where the view can rest (`heard`). */
    rests?: boolean;
    /** The line the view starts at. */
    from?: number;
    /**
     * Rows of page past Neovim's grid each way (`page.ts`), fetched as
     * soon as Neovim's view moves, `pageRtt` after it (none: no page).
     */
    page?: number;
    pageRtt?: number;
  } = {},
) {
  const { heights = [], last = 100_000, rtt = 30 } = options;
  let view = newScrollView();
  const height = (line: number) => heights[line] ?? 1;
  // Topline as a line, and as rows from the top.
  let line = options.from ?? 0;
  let top = 0;
  for (let l = 0; l < line; l += 1) top += height(l);
  const start = top;
  // The rows Neovim's scrolls have shown so far.
  let shown = 0;
  let answer:
    | { at: number; rows: number; code: number; rests: number[] }
    | undefined;
  const seen: { t: number; at: number }[] = [];
  const queue = [...events];
  const scroll = (n: number, exact: boolean, toward: number) => {
    let done = 0;
    while (done < Math.abs(n)) {
      const d = n > 0 ? height(line) : line > 0 ? height(line - 1) : 0;
      if (d === 0 || (n > 0 && top + d > last)) break;
      if (exact && done + d > Math.abs(n) && n > 0 !== toward > 0) break;
      line += Math.sign(n);
      top += Math.sign(n) * d;
      done += d;
    }
    return Math.sign(n) * done;
  };
  let inputEnd = 0;
  // Exact requests Neovim could not land on as asked (a wrapped line's row).
  let misses = 0;
  // Neovim's view each frame, as the page was fetched at: at rest before
  // the gesture, it was fetched already.
  const pageAt: number[] = Array.from(
    { length: Math.ceil((options.pageRtt ?? 0) / 16) + 1 },
    () => start,
  );
  for (let now = 0; now < 4000; now += 16) {
    while (queue.length > 0 && queue[0]![1] <= now) {
      const [dy, at] = queue.shift()!;
      // The painter lets an inactive view go: the next event starts anew.
      if (!isActive(view)) view = newScrollView();
      wheeled(view, dy, at, CH);
      inputEnd = at;
    }
    if (answer && answer.at <= now) {
      if (options.rests !== false)
        heard(view, answer.rows, answer.rests, CH, now);
      replied(view, answer.code, now);
      if (answer.rows !== 0) shifted(view, answer.rows, CH, TEXT, now);
      shown += answer.rows;
      answer = undefined;
    }
    if (options.page !== undefined) {
      // The page as fetched `pageRtt` ago at Neovim's view then, counted
      // from its view now; never past the buffer's ends.
      const lag = Math.max(0, Math.floor((options.pageRtt ?? 0) / 16));
      const at =
        pageAt.length > lag ? pageAt[pageAt.length - 1 - lag]! : undefined;
      const seenTop = start + shown;
      if (at === undefined) paged(view, 0, 0);
      else {
        const below = Math.min(at + options.page, last - ROWS) - seenTop;
        const above = seenTop - Math.max(0, at - options.page);
        paged(view, above * CH, below * CH);
      }
    }
    pageAt.push(start + shown);
    const request = step(view, now, CH, ROWS, 2);
    if (request) {
      const rows = scroll(request.rows, request.exact, request.toward ?? 0);
      if (request.exact && rows !== request.rows) misses += 1;
      // The rows the view can rest on near its new top: lines' starts.
      const rests: number[] = [];
      for (let l = 0, r = 0; r <= top + 2 * ROWS; r += height(l), l += 1)
        if (r >= top - 2 * ROWS) rests.push(r - top);
      answer = { at: now + rtt, rows, code: rows !== 0 ? 1 : 0, rests };
    }
    seen.push({ t: now, at: start * CH + shown * CH + view.off });
    if (queue.length === 0 && !answer && !isActive(view))
      return { seen, top, rest: now, inputEnd, view, misses };
  }
  return { seen, top, rest: Infinity, inputEnd, view, misses };
}

/** A trackpad's flick: `first` px a frame, its momentum decaying by `decay` a frame. */
function flick(first: number, decay = 0.92, from = 0) {
  const events: [number, number][] = [];
  for (let d = first, at = from; Math.abs(d) >= 0.25; d *= decay, at += 16)
    events.push([d, at]);
  return events;
}

/** What the motion does after its input ended: steps (px a frame), the largest change of step, a stop followed by a move. */
function ending(seen: readonly { t: number; at: number }[], inputEnd: number) {
  const steps = seen.slice(1).map((s, i) => ({
    t: s.t,
    d: s.at - seen[i]!.at,
  }));
  // From where the input ended, or its last fast frame (a frame takes in
  // as many events as came: a swipe's steps are as uneven as they are).
  const ended = steps.findIndex((s) => s.t > inputEnd);
  let slow = 0;
  steps.forEach((s, i) => {
    if (Math.abs(s.d) >= 6) slow = i + 1;
  });
  const end = Math.min(ended < 0 ? steps.length : ended, slow);
  let jump = 0;
  let restarted = false;
  let stopped = false;
  for (let i = Math.max(1, end); i < steps.length; i += 1) {
    jump = Math.max(jump, Math.abs(steps[i]!.d) - Math.abs(steps[i - 1]!.d));
    if (stopped && Math.abs(steps[i]!.d) > 0.5) restarted = true;
    if (Math.abs(steps[i]!.d) === 0 && Math.abs(steps[i - 1]!.d) === 0)
      stopped = true;
  }
  return { steps, jump, restarted };
}

function monotonic(seen: readonly { at: number }[], dir: number): boolean {
  return seen.every((s, i) => i === 0 || dir * (s.at - seen[i - 1]!.at) >= 0);
}

describe("a gesture's landing", () => {
  it("lands a flick on a row in its own deceleration, Neovim there", () => {
    const { seen, top, rest, inputEnd, view } = glide(flick(37));
    const end = seen.at(-1)!.at;
    expect(rest).toBeLessThan(Infinity);
    expect(end % CH).toBe(0);
    expect(top * CH).toBe(end);
    expect(view.off).toBe(0);
    expect(monotonic(seen, 1)).toBe(true);
    // Never past where it ends.
    expect(Math.max(...seen.map((s) => s.at))).toBe(end);
    const { jump, restarted } = ending(seen, inputEnd);
    // No stop and second move, no step bigger than the one before by more
    // than a pixel (the old settle: a stop of 110 ms and more, then a step
    // several times the last).
    expect(restarted).toBe(false);
    expect(jump).toBeLessThanOrEqual(1);
  });

  it("never goes back when its request is answered after the wheel took over", () => {
    // A pause of a little over 40 ms lands, and asks Neovim back to the
    // row; the wheel turns on before the answer, a tick gliding ahead.
    // Neovim then comes back behind the display: the display waits there
    // for the rows, it does not go back.
    const view = newScrollView();
    let shown = 0;
    let at = 0;
    const seen: number[] = [];
    const frame = (now: number) => {
      const ask = step(view, now, CH, ROWS, 2);
      seen.push(shown * CH + view.off);
      return ask;
    };
    wheeled(view, 30, 0, CH);
    frame(0);
    replied(view, 1, 10);
    shifted(view, 8, CH, TEXT, 10);
    shown += 8;
    // Notches, not fine events: no coast takes the landing on to where
    // Neovim was led.
    for (at = 16; at <= 96; at += 16) {
      wheeled(view, 60, at, CH);
      const ask = frame(at);
      if (ask) {
        replied(view, 1, at + 4);
        shifted(view, ask.rows, CH, TEXT, at + 4);
        shown += ask.rows;
      }
    }
    // The pause: a landing asks Neovim back.
    let back: ReturnType<typeof step>;
    for (at = 112; at <= 400 && !back?.exact; at += 16) {
      back = frame(at);
      if (back && !back.exact) {
        replied(view, 1, at + 4);
        shifted(view, back.rows, CH, TEXT, at + 4);
        shown += back.rows;
      }
    }
    expect(back?.exact).toBe(true);
    expect(back!.rows).toBeLessThan(0);
    // The wheel again, a tick, before the answer.
    wheeled(view, 50, at, CH);
    frame(at);
    frame(at + 16);
    frame(at + 32);
    replied(view, 1, at + 40);
    shifted(view, back!.rows, CH, TEXT, at + 40);
    shown += back!.rows;
    at += 32;
    for (let now = at + 16; now < at + 400; now += 16) {
      const ask = frame(now);
      if (ask) {
        replied(view, 1, now + 4);
        shifted(view, ask.rows, CH, TEXT, now + 4);
        shown += ask.rows;
      }
    }
    expect(
      monotonic(
        seen.map((v) => ({ at: v })),
        1,
      ),
    ).toBe(true);
  });

  it("lets the last pixels of a flick it landed go, not a row of their own", () => {
    // Landed on the wheel's own place (nothing owed), its momentum's last
    // events still come: a few pixels past the row, not a new landing a
    // row on.
    const view = newScrollView();
    view.dir = 1;
    view.wheelAt = 0;
    view.speed = 0.05;
    view.peak = { speed: 2, at: -500 };
    view.landed = true;
    view.flung = true;
    view.open = true;
    view.settled = true;
    for (let at = 16; at <= 160; at += 16) {
      wheeled(view, 0.5, at, CH);
      expect(step(view, at, CH, ROWS, 2)).toBeUndefined();
      expect(view.off).toBe(0);
    }
  });

  it("takes a momentum's late small events as the momentum, not a tick", () => {
    // A busy page: the tail's events 80 ms apart. Each would be a tick and
    // a line's glide; while the momentum lands they go on landing it.
    const events = flick(37).map(([d, at], i): [number, number] => [
      d,
      i > 30 ? at + (i - 30) * 64 : at,
    ]);
    const { seen, top, inputEnd } = glide(events);
    expect(top * CH).toBe(seen.at(-1)!.at);
    expect(monotonic(seen, 1)).toBe(true);
    const { restarted, jump } = ending(seen, inputEnd);
    expect(restarted).toBe(false);
    expect(jump).toBeLessThanOrEqual(1);
  });

  it("takes the last of a momentum it landed past without moving again", () => {
    // Landed a few pixels past where the wheel is (the momentum died a
    // little faster than it seemed to): its last events are what it
    // already went, not a start of their own onto the next row.
    const view = newScrollView();
    view.dir = 1;
    view.wheelAt = 0;
    view.speed = 0.05;
    view.peak = { speed: 2, at: -500 };
    view.landed = true;
    view.settled = true;
    view.credit = 0.6;
    for (const at of [16, 32]) {
      wheeled(view, 0.28, at, CH);
      expect(step(view, at, CH, ROWS, 2)).toBeUndefined();
      expect(view.off).toBe(0);
    }
    expect(view.land).toBeUndefined();
  });

  it("goes up as down", () => {
    const { seen, top, inputEnd } = glide(flick(-30));
    const end = seen.at(-1)!.at;
    expect(end % CH).toBe(0);
    expect(top * CH).toBe(end);
    expect(monotonic(seen, -1)).toBe(true);
    const { jump, restarted } = ending(seen, inputEnd);
    expect(restarted).toBe(false);
    expect(jump).toBeLessThanOrEqual(1);
  });

  it("over a slow link too, waiting at what is drawn", () => {
    // Neovim 180 ms away: the display waits for rows now and then, as it
    // does while following the wheel, and lands on Neovim's row.
    const { seen, top } = glide(flick(37), { rtt: 180 });
    expect(top * CH).toBe(seen.at(-1)!.at);
    expect(seen.at(-1)!.at % CH).toBe(0);
    expect(monotonic(seen, 1)).toBe(true);
  });

  it("over wrapped lines lands on a line's start, known up front, in one motion", () => {
    // Lines of one, two and three rows: Neovim rests only at their starts,
    // which each answer tells (`heard`): the landing aims at one from the
    // start, and Neovim lands exactly where it is asked, however late it
    // answers.
    const heights = Array.from({ length: 600 }, (_, i) =>
      i % 5 === 0 ? 3 : i % 3 === 0 ? 2 : 1,
    );
    const starts = new Set<number>();
    for (let i = 0, r = 0; i < heights.length; r += heights[i]!, i += 1)
      starts.add(r);
    let blind = 0;
    for (const rtt of [30, 120])
      for (const first of [37, 33, 29, 26, 23, 19, 15, -15, -23, -37]) {
        const run = (rests: boolean) =>
          glide(flick(first), { heights, rtt, rests, from: 300 });
        const { seen, top, inputEnd, misses } = run(true);
        const end = seen.at(-1)!.at;
        const what = `${first} px a frame, ${rtt} ms away`;
        expect(starts.has(end / CH), what).toBe(true);
        expect(top * CH, what).toBe(end);
        expect(misses, what).toBe(0);
        expect(monotonic(seen, Math.sign(first)), what).toBe(true);
        // Over a slow link the display also waits for rows while it follows
        // the wheel (as on flat text): its ending is held at 30 ms.
        if (rtt === 30) {
          const { restarted, jump } = ending(seen, inputEnd);
          expect(restarted, what).toBe(false);
          expect(jump, what).toBeLessThanOrEqual(1);
        }
        blind += run(false).misses;
      }
    // Not told where it can rest, it asks for rows Neovim cannot land on.
    expect(blind).toBeGreaterThan(0);
  });

  it("into the end of the buffer lands where it ends, no further and no bounce", () => {
    const { seen, top, inputEnd } = glide(flick(37), { last: 12 });
    const end = seen.at(-1)!.at;
    expect(top).toBe(12);
    expect(end).toBe(12 * CH);
    expect(monotonic(seen, 1)).toBe(true);
    expect(Math.max(...seen.map((s) => s.at))).toBe(end);
    expect(ending(seen, inputEnd).restarted).toBe(false);
  });

  it("into the top of the buffer the same", () => {
    const { seen, top } = glide(flick(-37));
    expect(top).toBe(0);
    expect(seen.at(-1)!.at).toBe(0);
    expect(monotonic(seen, -1)).toBe(true);
    expect(Math.min(...seen.map((s) => s.at))).toBe(0);
  });

  it("of a burst of notches that stops at once eases onto the next row, not back", () => {
    // Linux notches (120 px): no momentum comes after them, none is waited
    // for.
    const events = Array.from({ length: 4 }, (_, i) => [120, i * 16] as const);
    const { seen, top, rest, inputEnd } = glide(events);
    const end = seen.at(-1)!.at;
    expect(end).toBe(24 * CH);
    expect(top * CH).toBe(end);
    expect(monotonic(seen, 1)).toBe(true);
    expect(ending(seen, inputEnd).restarted).toBe(false);
    expect(rest - inputEnd).toBeLessThan(LAND_GAP_MS + landMaxMs(CH) + 100);
  });

  it("of fine events that stop at speed coasts on a little, for the momentum to come", () => {
    // 13 px a frame (0.8 px/ms), stopped: a finger lifted. It goes on
    // about COAST_MS at that speed, to a row.
    const events = Array.from({ length: 10 }, (_, i) => [13, i * 16] as const);
    const { seen, top, inputEnd } = glide(events);
    const end = seen.at(-1)!.at;
    const input = 130 + CH; // and the first tick's line
    expect(end).toBeGreaterThan(input);
    expect(end).toBeLessThanOrEqual(input + 0.85 * COAST_MS + CH);
    expect(top * CH).toBe(end);
    expect(monotonic(seen, 1)).toBe(true);
    expect(ending(seen, inputEnd).restarted).toBe(false);
  });

  it("gives way to the wheel mid-landing, from where the display is", () => {
    // A flick, and before it has landed a second one the same way, then
    // a turn back.
    const second = flick(37, 0.92, 520);
    const { seen, top } = glide([...flick(37), ...second]);
    const firstEnd = second[0]![1];
    const until = seen.filter((s) => s.t <= firstEnd + 400);
    expect(monotonic(until, 1)).toBe(true);
    expect(top * CH).toBe(seen.at(-1)!.at);
    const back = glide([...flick(37), [-4, 700]]);
    expect(back.top * CH).toBe(back.seen.at(-1)!.at);
    expect(back.seen.at(-1)!.at % CH).toBe(0);
  });

  it("leaves a notch's glide alone: one line, nothing more asked", () => {
    const { seen, top } = glide([[4, 0]]);
    expect(top).toBe(1);
    expect(seen.at(-1)!.at).toBe(CH);
  });
});

function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/**
 * A Mac trackpad's swipe: the finger's contact speeding up, the pause when
 * it lifts (`gap` ms), then the momentum the OS makes, decaying by `decay`
 * every 16 ms, its events 8 to 50 ms apart.
 */
function macSwipe(gap: number, decay: number, seed: number) {
  const events: [number, number][] = [];
  let t = 0;
  for (const d of [3, 8, 14, 20, 26, 30, 32, 30]) {
    events.push([d, t]);
    t += 16;
  }
  t += gap - 16;
  const random = seeded(seed);
  for (let d = 30; d >= 0.25; ) {
    events.push([Math.round(d * 100) / 100, t]);
    const dt = 8 + Math.floor(random() * 42);
    d *= decay ** (dt / 16);
    t += dt;
  }
  return events;
}

/** A hard spin of an accelerating wheel, and its free spin's last notches further and further apart. */
function wheelSpin() {
  const events: [number, number][] = [];
  let t = 0;
  for (const d of [4, 10, 24, 48, 72, 80, 60, 36]) {
    events.push([d, t]);
    t += 18;
  }
  for (const [d, gap] of [
    [12, 40],
    [8, 60],
    [6, 90],
    [4, 130],
    [4, 170],
  ] as const) {
    t += gap;
    events.push([d, t]);
  }
  return events;
}

/**
 * The second scroll: once the display has slowed to a stop (three frames
 * under 2 px), the most it moves in a frame after.
 */
function again(seen: readonly { at: number }[]): number {
  let slow = 0;
  let settled = false;
  let most = 0;
  for (let i = 1; i < seen.length; i += 1) {
    const d = Math.abs(seen[i]!.at - seen[i - 1]!.at);
    if (settled) most = Math.max(most, d);
    else {
      slow = d < 2 ? slow + 1 : 0;
      settled = slow >= 3;
    }
  }
  return most;
}

describe("a Mac's late momentum", () => {
  it("is taken on by the motion under way: no settling, then a second scroll", () => {
    // Before: the display landed in the lift's pause (or stood), then the
    // momentum's first events moved it again — a tick's line and its
    // pixels, 20–45 px a frame after a stop.
    for (const gap of [30, 60, 100, 150])
      for (const decay of [0.9, 0.95])
        for (const seed of [1, 7, 42]) {
          const events = macSwipe(gap, decay, seed * gap);
          const { seen, top } = glide(events, { from: 50 });
          const what = `a ${gap} ms pause, ${decay} a frame, seed ${seed}`;
          const end = seen.at(-1)!.at;
          expect(top * CH, what).toBe(end);
          expect(end % CH, what).toBe(0);
          expect(monotonic(seen, 1), what).toBe(true);
          expect(again(seen), what).toBeLessThanOrEqual(6);
          // As far as the wheel went and a coast at most: not a scroll of
          // its own.
          const input = events.reduce((sum, [d]) => sum + d, 0);
          expect(end - seen[0]!.at, what).toBeLessThanOrEqual(
            input + COAST_MS * 2 + 3 * CH,
          );
        }
  });

  it("over a slow link too", () => {
    for (const gap of [60, 150]) {
      const { seen, top } = glide(macSwipe(gap, 0.92, 3), {
        from: 50,
        rtt: 150,
      });
      expect(top * CH).toBe(seen.at(-1)!.at);
      expect(monotonic(seen, 1)).toBe(true);
    }
  });

  it("of a hard-spun wheel takes its free spin's last notches as the spin, not lines of their own", () => {
    // Before: each late notch (40–170 ms apart) was a tick, a line's glide
    // after the spin had settled.
    const events = wheelSpin();
    const { seen, top } = glide(events, { from: 50 });
    expect(top * CH).toBe(seen.at(-1)!.at);
    expect(monotonic(seen, 1)).toBe(true);
    expect(again(seen)).toBeLessThanOrEqual(2);
  });

  it("leaves a notch alone, and each of a slowly turned wheel's a line", () => {
    expect(glide([[4, 0]]).seen.at(-1)!.at).toBe(CH);
    const { seen } = glide([
      [4, 0],
      [4, 120],
      [4, 240],
    ]);
    expect(seen.at(-1)!.at).toBe(3 * CH);
  });
});

/** Steps (px a frame) from the first frame that moves to the last. */
function moves(seen: readonly { at: number }[]): number[] {
  const steps = seen.slice(1).map((s, i) => s.at - seen[i]!.at);
  const first = steps.findIndex((d) => d !== 0);
  let last = steps.length;
  while (last > 0 && steps[last - 1] === 0) last -= 1;
  return first < 0 ? [] : steps.slice(first, last);
}

describe("the wheel's curve", () => {
  // The person: "最初よりも中間のほうが移動量が多くて、典型的な詰まった感じ".
  // Measured before (16 ms frames, 20 px rows, Neovim answering in 30 ms):
  // a notch was the ease-out cubic, but notches in quick succession stalled
  // and surged (Linux, 60 ms apart: 42 30.5 4.5 15.5 90 27; a Mac's 4 px,
  // 70 ms apart: 3.5 1 1.5 15.5), and a landing from rest was an ease in
  // and out over up to 600 ms (a Mac swipe's momentum: 3 3 3.5 4 … 9 9 …).

  it("moves a notch most in its first frame, a third of the way, and lands on its line", () => {
    for (const [dy, rtt] of [
      [4, 8],
      [4, 30],
      [120, 8],
      [120, 30],
    ] as const) {
      const { seen } = glide([[dy, 0]], { rtt });
      const steps = moves(seen);
      const total = steps.reduce((a, b) => a + b, 0);
      for (const s of steps.slice(1))
        expect(s, `${dy} px, ${rtt} ms`).toBeLessThanOrEqual(steps[0]!);
      expect(steps[0]! / total).toBeGreaterThanOrEqual(0.3);
      expect(steps[0]! / total).toBeLessThanOrEqual(0.4);
      // About 120 ms: eight frames at most.
      expect(steps.length).toBeLessThanOrEqual(8);
      expect(seen.at(-1)!.at % CH).toBe(0);
    }
  });

  it("takes on a notch that comes mid-glide without a stall: no frame stands between them", () => {
    for (const rtt of [8, 30])
      for (const [dy, gap] of [
        [4, 70],
        [120, 60],
        [120, 30],
      ] as const) {
        const events = [0, 1, 2, 3].map((i) => [dy, i * gap] as const);
        const { seen, top } = glide(events, { rtt });
        const steps = moves(seen);
        const what = `${dy} px every ${gap} ms, ${rtt} ms`;
        // Until the last notch's own glide: every frame moves a pixel and more.
        const until = Math.ceil((3 * gap) / 16) + 1;
        for (const s of steps.slice(0, until))
          expect(s, what).toBeGreaterThanOrEqual(1);
        // Each notch's step is at least the one before it: taken on, not
        // started again from rest.
        expect(monotonic(seen, 1), what).toBe(true);
        expect(seen.at(-1)!.at % CH, what).toBe(0);
        expect(top * CH, what).toBe(seen.at(-1)!.at);
      }
  });

  it("follows a trackpad's pixels as they come, no ease on them", () => {
    // A swipe of 6 px events every frame: once its first tick has glided,
    // each frame moves by that frame's event, exactly.
    const events = Array.from({ length: 30 }, (_, i) => [6, i * 16] as const);
    const { seen } = glide(events, { rtt: 8 });
    const steps = seen.slice(1).map((s, i) => s.at - seen[i]!.at);
    const after = steps.slice(Math.ceil(GLIDE_MS / 16) + 2, 29);
    expect(after.length).toBeGreaterThan(10);
    for (const s of after) expect(s).toBe(6);
  });

  it("lands a Mac's momentum after a pause at its own speed, slowing from there", () => {
    const { seen } = glide(macSwipe(100, 0.92, 7), { rtt: 30 });
    const steps = moves(seen);
    // From the momentum's first frame on, it only slows (by a pixel and a
    // half at most: the momentum's events come unevenly).
    const resume = steps.findIndex((s, i) => i > 4 && s > 2 * steps[i - 1]!);
    expect(resume).toBeGreaterThan(0);
    for (let i = resume + 1; i < steps.length; i += 1)
      expect(steps[i]!).toBeLessThanOrEqual(steps[i - 1]! + 1.5);
  });

  it("eases a tmux pane's scrolls one into the next, never slower at each", () => {
    // Copy mode's shifts (`setShiftedGrids`), three rows every 48 ms.
    const view = newScrollView();
    const offs: number[] = [];
    for (let now = 0; now <= 400; now += 16) {
      if (now % 48 === 0 && now <= 144)
        shifted(view, 3, CH, TEXT, now, GLIDE_MS);
      step(view, now, CH, ROWS, 2);
      offs.push(view.off);
    }
    // The content's place: each shift is 60 px more scrolled.
    const place = offs.map(
      (o, i) => o + 60 * Math.min(4, Math.floor(i / 3) + 1),
    );
    const steps = place.slice(1).map((p, i) => p - place[i]!);
    // Every frame moves until the last shift has glided; each shift's
    // frame at least as much as the one before it.
    for (const s of steps.slice(0, 12)) expect(s).toBeGreaterThan(1);
    for (const i of [2, 5, 8])
      expect(steps[i]!).toBeGreaterThanOrEqual(steps[i - 1]!);
    expect(Math.abs(offs.at(-1)!)).toBe(0);
  });
});

describe("the page past Neovim's grid", () => {
  // The person: 「ネイティブページみたいに長いページがあってそれをスクロールする」
  // — the display moves the frame the input comes, whatever Neovim's
  // latency; rows it has not drawn are the page's, replaced in place.
  // The first frame drawn after the input (16 ms frames, the input at 0).
  const firstMove = (seen: readonly { t: number; at: number }[]) =>
    seen.find((s) => s.at !== seen[0]!.at)?.t ?? Infinity;

  it("moves a notch, a flick and a swipe in their first frame at any latency", () => {
    for (const rtt of [0, 30, 100, 200]) {
      for (const events of [
        [[120, 0]] as [number, number][],
        [[4, 0]] as [number, number][],
        flick(37),
      ]) {
        const { seen } = glide(events, { rtt, page: 2 * ROWS });
        expect(firstMove(seen), `${rtt} ms`).toBeLessThanOrEqual(16);
        const without = glide(events, { rtt }).seen;
        if (rtt >= 100) expect(firstMove(without)).toBeGreaterThanOrEqual(rtt);
      }
    }
  });

  it("is moved through without a stall or a jump when Neovim's rows come", () => {
    for (const rtt of [0, 30, 100, 200]) {
      const { seen, top, rest } = glide(flick(37), { rtt, page: 2 * ROWS });
      const end = seen.at(-1)!.at;
      expect(rest).toBeLessThan(Infinity);
      expect(monotonic(seen, 1)).toBe(true);
      // No frame moves more than the flick's own fastest (a row shifted
      // in at a reconciliation would), and none stands before the end.
      const steps = moves(seen);
      for (const d of steps) expect(d, `${rtt} ms`).toBeLessThanOrEqual(40);
      expect(steps.slice(0, 10).every((d) => d > 0)).toBe(true);
      // Landed on a row, Neovim there.
      expect(end % CH).toBe(0);
      expect(top * CH).toBe(end);
    }
  });

  it("a flick past the page waits at its edge, then goes on: no row shifts", () => {
    // The page a few rows only, fetched late (a slow link): the display
    // runs onto it at once, stops where it ends, never back.
    const { seen, top, rest } = glide(flick(60, 0.97), {
      rtt: 200,
      page: 10,
      pageRtt: 200,
    });
    expect(rest).toBeLessThan(Infinity);
    expect(monotonic(seen, 1)).toBe(true);
    expect(firstMove(seen)).toBeLessThanOrEqual(16);
    expect(seen.at(-1)!.at % CH).toBe(0);
    expect(top * CH).toBe(seen.at(-1)!.at);
  });

  it("lands at the buffer's end where it ends, no further and no bounce", () => {
    const { seen, top } = glide(flick(37), {
      rtt: 200,
      page: 2 * ROWS,
      last: ROWS + 30,
    });
    expect(monotonic(seen, 1)).toBe(true);
    expect(seen.at(-1)!.at).toBe(top * CH);
    expect(top).toBeLessThanOrEqual(30);
  });
});
