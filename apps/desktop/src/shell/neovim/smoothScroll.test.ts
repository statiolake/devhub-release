/**
 * Pixel scrolling frame by frame, against a model Neovim: it scrolls by
 * whole rows, answers a request in `rtt` ms and draws the scroll in the
 * same moment (the painter's `shifted`, with the snapshot of the display
 * as it was). Each frame: where the display is in the buffer, how far it
 * moved, and how many of its pixel rows neither Neovim's grid nor the
 * snapshot drew.
 */
import { describe, expect, it } from "vitest";
import {
  END_MS,
  GLIDE_MS,
  LEAD_ROWS,
  newScrollView,
  replied,
  shifted,
  step,
  wheeled,
  isActive,
  type ScrollView,
} from "./smoothScroll";
import {
  macFlick,
  notches,
  oldSwipe,
  type WheelEvent,
} from "../wheelMomentum.fixtures";

const CH = 20;
const ROWS = 30;
const TEXT = ROWS * CH;
const FRAME = 16;

interface Frame {
  readonly t: number;
  /** The display's top, in px from the buffer's first row. */
  readonly at: number;
  readonly fast: boolean;
  /** Neovim's topline (rows). */
  readonly top: number;
  /** Pixel rows nothing drew (background). */
  readonly bare: number;
  /** Pixel rows the snapshot drew from anywhere but where it was taken. */
  readonly wrong: number;
}

interface Sim {
  readonly view: ScrollView;
  top: number;
  readonly frames: Frame[];
  readonly requests: number[];
  /** Neovim's own scroll (a key), now. */
  key(rows: number): void;
  run(until: number): void;
  wheel(dy: number): void;
  /** Wheel events at their own times, frame by frame, then `after` ms more. */
  play(events: readonly WheelEvent[], after?: number): void;
  t: number;
}

function sim(lines = 100_000, rtt = 30, dpr = 1): Sim {
  const view = newScrollView({ speed: 60 });
  const replies: { at: number; rows: number }[] = [];
  // The snapshot's top, in buffer px, where it was taken.
  let ghostAt: number | undefined;
  const s: Sim = {
    view,
    top: 0,
    frames: [],
    requests: [],
    t: 0,
    key(rows) {
      scroll(rows);
    },
    wheel(dy) {
      wheeled(view, dy, s.t, CH);
    },
    run(until) {
      for (; s.t <= until; s.t += FRAME) frame();
    },
    play(events, after = 600) {
      const queue = [...events];
      const end = (events.at(-1)?.[1] ?? s.t) + after;
      for (; s.t <= end; s.t += FRAME) {
        while (queue.length > 0 && queue[0]![1] <= s.t) {
          const [dy, at] = queue.shift()!;
          wheeled(view, dy, at, CH);
        }
        frame();
      }
    },
  };
  const last = lines - 1;
  function scroll(rows: number): number {
    const to = Math.min(last, Math.max(0, s.top + rows));
    const went = to - s.top;
    if (went !== 0) {
      ghostAt = s.top * CH + view.off;
      s.top = to;
      shifted(view, went, CH, TEXT, s.t);
      // A jump of more than a window: the snapshot is put beside the grid.
      if (Math.abs(went * CH) > TEXT) ghostAt = s.top * CH + (view.ghost ?? 0);
    }
    return went;
  }
  function frame() {
    for (const r of replies.splice(0).filter((r) => {
      if (r.at <= s.t) return true;
      replies.push(r);
      return false;
    })) {
      const went = scroll(r.rows);
      replied(view, went !== 0 ? 1 : 0, went, CH, s.t);
    }
    const before = s.frames.at(-1);
    const request = step(view, s.t, CH, ROWS, dpr);
    if (request) {
      s.requests.push(request.rows);
      replies.push({ at: s.t + rtt, rows: request.rows });
    }
    const off = view.off;
    let bare = 0;
    let wrong = 0;
    for (let y = 0; y < TEXT; y += 1) {
      const p = off + y;
      if (p >= 0 && p < TEXT) continue;
      const g = view.ghost;
      if (g !== undefined && p >= g && p < g + TEXT) {
        if (ghostAt === undefined || ghostAt !== s.top * CH + g) wrong += 1;
        continue;
      }
      bare += 1;
    }
    const at = s.top * CH + off;
    if (before === undefined || before.t !== s.t)
      s.frames.push({ t: s.t, at, fast: view.fast, top: s.top, bare, wrong });
  }
  return s;
}

/** Feed `px` a frame for `ms`, a frame at a time. */
function drag(s: Sim, px: (i: number) => number, ms: number): void {
  const end = s.t + ms;
  for (let i = 0; s.t < end; i += 1) {
    s.wheel(px(i));
    s.run(s.t);
  }
}

function moves(frames: readonly Frame[]): number[] {
  return frames.slice(1).map((f, i) => f.at - frames[i]!.at);
}

describe("a slow drag", () => {
  it("follows the wheel and asks Neovim a line at a time, nothing per frame", () => {
    const s = sim();
    drag(s, () => 5, 400);
    const n = s.frames.length;
    s.run(s.t + 400);
    expect(s.frames.slice(0, n).every((f) => !f.fast)).toBe(true);
    expect(s.requests.every((r) => r === 1)).toBe(true);
    // One request per line, far fewer than the frames.
    expect(s.requests.length).toBe(s.top);
    expect(s.requests.length).toBeLessThan(n / 2);
    // Moved with the wheel: 5 px a frame (after the first).
    expect(
      moves(s.frames.slice(1, n - 1)).every((d) => Math.abs(d - 5) < 0.6),
    ).toBe(true);
  });

  it("settles on Neovim's line, the next one the way it went", () => {
    const s = sim();
    drag(s, () => 7, 160);
    s.run(s.t + 400);
    expect(s.view.off).toBe(0);
    expect(s.view.pending).toBe(0);
    expect(isActive(s.view)).toBe(false);
    const final = s.frames.at(-1)!.at;
    expect(final % CH).toBe(0);
    // Never back.
    expect(moves(s.frames).every((d) => d >= -0.5)).toBe(true);
  });

  it("a tiny tick moves one whole line", () => {
    const s = sim();
    s.wheel(3);
    s.run(400);
    expect(s.top).toBe(1);
    expect(s.view.off).toBe(0);
  });

  it("going back draws the row from the snapshot, never anything else", () => {
    const s = sim();
    drag(s, () => 6, 200);
    drag(s, () => -6, 200);
    s.run(s.t + 400);
    expect(s.frames.every((f) => f.wrong === 0)).toBe(true);
  });

  it("stops at the end of a short file", () => {
    const s = sim(10);
    drag(s, () => 8, 600);
    s.run(s.t + 600);
    expect(s.top).toBe(9);
    expect(s.view.off).toBe(0);
    expect(isActive(s.view)).toBe(false);
  });
});

describe("a fast wheel", () => {
  it("sends its lines at once and glides on what Neovim drew", () => {
    const s = sim();
    drag(s, () => 60, 300);
    s.run(s.t + 500);
    expect(s.frames.some((f) => f.fast)).toBe(true);
    // Coalesced: one request out at a time, several lines each.
    expect(Math.max(...s.requests)).toBeGreaterThan(1);
    expect(s.requests.length).toBeLessThan(s.frames.length / 2);
    // Only the rows sent for and not drawn yet, at the leading edge.
    expect(
      s.frames.every((f) => f.bare <= LEAD_ROWS * CH && f.wrong === 0),
    ).toBe(true);
    expect(s.view.off).toBe(0);
    expect(s.frames.at(-1)!.at % CH).toBe(0);
  });

  it("flips mode mid-gesture both ways with no jump and no stall", () => {
    const s = sim();
    // Slow, fast, slow, fast, slow: a trackpad speeding up and easing off.
    const speed = (i: number) => {
      const phase = Math.floor(i / 12) % 2;
      return phase === 0 ? 6 : 45;
    };
    drag(s, speed, 16 * 60);
    const frames = s.frames.slice(0, -1);
    const flips = frames.filter(
      (f, i) => i > 0 && f.fast !== frames[i - 1]!.fast,
    );
    expect(flips.length).toBeGreaterThanOrEqual(3);
    expect(frames.some((f) => f.fast) && frames.some((f) => !f.fast)).toBe(
      true,
    );
    const d = moves(frames.slice(2));
    // Always moving forward, never stalled.
    expect(Math.min(...d)).toBeGreaterThan(0.5);
    // No jump: never more than the fast hand's own pixels plus a catch-up.
    expect(Math.max(...d)).toBeLessThan(80);
    // And continuous frame to frame around each flip.
    for (const f of flips) {
      const i = frames.indexOf(f) - 2;
      if (i < 1 || i >= d.length) continue;
      expect(Math.abs(d[i]! - d[i - 1]!)).toBeLessThan(40);
    }
  });
});

describe("Neovim's own scroll", () => {
  it("animates <C-d> from the grid and its snapshot only", () => {
    const s = sim();
    s.run(32);
    s.key(15);
    s.run(s.t + GLIDE_MS + 100);
    expect(s.requests).toEqual([]);
    const d = moves(s.frames.slice(2));
    expect(d.filter((x) => x > 0).length).toBeGreaterThan(3);
    // Fastest first.
    expect(d[0]).toBeGreaterThanOrEqual(d[3]!);
    expect(s.frames.every((f) => f.bare === 0 && f.wrong === 0)).toBe(true);
    expect(s.view.off).toBe(0);
  });

  it("a key mid-animation retargets in the frame it comes, at speed", () => {
    const s = sim();
    s.run(32);
    s.key(15);
    s.run(s.t + 32);
    const v = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    s.key(15);
    // Taken on in the frame it comes, from where the display is (no jump
    // back, no stand), and faster from the next.
    s.run(s.t);
    const now = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    expect(now).toBeGreaterThan(0);
    expect(now).toBeLessThanOrEqual(v);
    s.run(s.t);
    const next = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    expect(next).toBeGreaterThan(now);
    s.run(s.t + 300);
    expect(s.top).toBe(30);
    expect(s.view.off).toBe(0);
  });

  it("a big jump slides one window, never through rows not drawn", () => {
    const s = sim();
    s.run(32);
    s.key(5000);
    expect(Math.abs(s.view.off)).toBeLessThanOrEqual(TEXT);
    s.run(s.t + 300);
    expect(s.frames.every((f) => f.bare === 0)).toBe(true);
    expect(s.view.off).toBe(0);
    expect(s.top).toBe(5000);
  });

  it("a key while the wheel goes is not taken back", () => {
    const s = sim();
    drag(s, () => 5, 100);
    s.key(15);
    s.run(s.t + 400);
    expect(s.top).toBeGreaterThanOrEqual(15);
    expect(s.view.off).toBe(0);
    expect(s.requests.every((r) => r > 0)).toBe(true);
  });
});

describe("the gesture's end", () => {
  it("settles after END_MS without an event", () => {
    const view = newScrollView();
    wheeled(view, 4, 0, CH);
    step(view, 0, CH, ROWS, 1);
    expect(view.settled).toBe(false);
    step(view, END_MS, CH, ROWS, 1);
    expect(view.settled).toBe(true);
    expect(view.want).toBe(CH);
  });
});

/** The display's speed each frame (px/ms) over `frames`. */
function speeds(frames: readonly Frame[]): number[] {
  return moves(frames).map((d) => d / FRAME);
}

/** The frames of a momentum's end: from `ms` before the display stopped to it. */
function ending(frames: readonly Frame[], ms: number): Frame[] {
  const final = frames.at(-1)!.at;
  let last = frames.length - 1;
  while (last > 0 && Math.abs(frames[last - 1]!.at - final) < 0.02) last -= 1;
  const stop = frames[last]!.t;
  return frames.filter((f) => f.t >= stop - ms && f.t <= stop);
}

describe("a momentum's landing", () => {
  const flicks: [string, WheelEvent[]][] = [
    ...[1, 2, 3].map(
      (seed) =>
        [`flick ${String(seed)}`, macFlick({ seed })] as [string, WheelEvent[]],
    ),
    ["a gentle flick", macFlick({ peak: 1.4, seed: 4 })],
    ["a hard flick", macFlick({ peak: 6, seed: 5 })],
    ["a slow decay", macFlick({ peak: 2.5, tau: 300, seed: 6 })],
    ["up", macFlick({ dir: -1, seed: 7, start: 0 })],
    ["the old swipe", oldSwipe(0.7, 2)],
  ];

  for (const [name, events] of flicks) {
    it(`lands on a line, slowing continuously onto it: ${name}`, () => {
      const s = sim(100_000, 30, 64);
      if (events.some(([d]) => d < 0)) {
        s.key(2000);
        s.run(s.t + 400);
      }
      const t0 = s.t;
      s.play(events.map(([d, at]) => [d, at + t0] as const));
      const frames = s.frames;
      expect(frames.at(-1)!.at % CH).toBe(0);
      expect(isActive(s.view)).toBe(false);
      // The last 150 ms: the speed only drops (to within rounding), and
      // never by much from one frame to the next.
      const end = speeds(ending(frames, 150));
      const dir = Math.sign(events[0]![0]);
      for (let i = 1; i < end.length; i += 1) {
        expect(dir * end[i]!).toBeLessThanOrEqual(dir * end[i - 1]! + 0.01);
        expect(Math.abs(end[i]! - end[i - 1]!)).toBeLessThan(0.15);
      }
      // Never back.
      expect(
        moves(frames.filter((f) => f.t > t0)).every((d) => dir * d >= -0.02),
      ).toBe(true);
      // After the last event, all but nothing more: it was on its line.
      const lastAt = events.at(-1)![1] + t0;
      const atLast = frames.filter((f) => f.t <= lastAt).at(-1)!.at;
      expect(Math.abs(frames.at(-1)!.at - atLast)).toBeLessThan(4);
      // Neovim was at the landing line (or past it, to come back to it
      // unseen) before the display came within half a line of it.
      const final = frames.at(-1)!.at;
      const near = frames.find(
        (f) => f.t > t0 && Math.abs(final - f.at) < CH / 2,
      )!;
      expect(dir * (near.top * CH - final)).toBeGreaterThanOrEqual(0);
    });
  }
});

/** The largest change of speed from one frame to the next (px/ms). */
function jerk(frames: readonly Frame[]): number {
  const v = speeds(frames);
  return Math.max(0, ...v.slice(1).map((x, i) => Math.abs(x - v[i]!)));
}

describe("a momentum whose prediction changes", () => {
  it("retargets smoothly: a decay that slows mid-way lands further, continuously", () => {
    // τ 150 ms for the first half, then 320: the stop predicted early is
    // short; each event moves it on, and the display follows.
    const events = macFlick({ seed: 8, tau: 150 });
    const half = events.findIndex(([d], i) => i > 10 && d < events[10]![0] / 2);
    const tail: [number, number][] = [];
    let [px, at] = events[half]!;
    while (px >= 0.16) {
      tail.push([px, at]);
      at += 16;
      px *= Math.exp(-16 / 320);
    }
    const flick = [...events.slice(0, half), ...tail];
    const s = sim(100_000, 30, 64);
    s.play(flick);
    const frames = s.frames;
    expect(frames.at(-1)!.at % CH).toBe(0);
    // From the momentum's slowing on: no jump of speed, frame to frame.
    const late = frames.filter((f) => f.t >= events[half]![1]);
    expect(jerk(late)).toBeLessThan(0.25);
    const lastAt = flick.at(-1)![1];
    const atLast = frames.filter((f) => f.t <= lastAt).at(-1)!.at;
    expect(Math.abs(frames.at(-1)!.at - atLast)).toBeLessThan(4);
    const end = speeds(ending(frames, 150));
    for (let i = 1; i < end.length; i += 1)
      expect(end[i]!).toBeLessThanOrEqual(end[i - 1]! + 0.01);
  });
});

describe("a stop without momentum: the settle", () => {
  it("a mouse wheel's notches settle on a line, from the speed they had", () => {
    const s = sim(100_000, 30, 64);
    // Fast notches (fast mode), then nothing: the settle takes on the
    // glide's speed, with no fresh ease.
    s.play(notches(8, 45, 24), 600);
    const frames = s.frames;
    expect(frames.at(-1)!.at % CH).toBe(0);
    expect(isActive(s.view)).toBe(false);
    const settleAt = 7 * 24 + END_MS;
    const around = frames.filter((f) => f.t >= settleAt - 48);
    expect(jerk(around)).toBeLessThan(0.5);
    expect(moves(frames).every((d) => d >= -0.02)).toBe(true);
  });

  it("a finger lifted without momentum settles on from where it was going", () => {
    const s = sim(100_000, 30, 64);
    drag(s, () => 7, 160);
    const v0 = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    s.run(s.t + 400);
    const frames = s.frames;
    expect(frames.at(-1)!.at % CH).toBe(0);
    // Slowing from the finger's own speed, never speeding up again.
    const after = moves(frames.slice(-30));
    expect(Math.max(...after)).toBeLessThanOrEqual(v0 + 0.5);
    expect(after.every((d) => d >= -0.02)).toBe(true);
  });
});
