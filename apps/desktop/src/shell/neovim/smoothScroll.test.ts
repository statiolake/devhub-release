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

const CH = 20;
const ROWS = 30;
const TEXT = ROWS * CH;
const FRAME = 16;

interface Frame {
  readonly t: number;
  /** The display's top, in px from the buffer's first row. */
  readonly at: number;
  readonly fast: boolean;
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
  t: number;
}

function sim(lines = 100_000, rtt = 30): Sim {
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
    const request = step(view, s.t, CH, ROWS, 1);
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
      s.frames.push({ t: s.t, at, fast: view.fast, bare, wrong });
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
