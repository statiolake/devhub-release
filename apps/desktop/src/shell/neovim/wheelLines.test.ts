import { describe, expect, it } from "vitest";
import { TICK_GAP_MS, WheelLines } from "./wheelLines";
import { glideOn, landingAt, reglide, type Landing } from "../landing";
import { GLIDE_MS } from "./smoothScroll";
import { macFlick, oldSwipe, type WheelEvent } from "../wheelMomentum.fixtures";

const LINE = 17;

/** Events `[delta, ms after the last]`, pixels: the lines each gives. */
function feed(
  events: readonly (readonly [number, number])[],
  mode = 0,
): number[] {
  const w = new WheelLines();
  let now = 1000;
  return events.map(([delta, dt]) => {
    now += dt;
    return w.lines(delta, mode, LINE, 40, now);
  });
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("a wheel's deltas as lines", () => {
  it("one tick is at least one line, however small", () => {
    expect(feed([[4, 0]])).toEqual([1]);
    expect(feed([[-1, 0]])).toEqual([-1]);
    expect(feed([[0.5, 0]])).toEqual([1]);
  });

  it("every tick of a slowly turned wheel is a line (a Mac's 4 px notches)", () => {
    const gap = TICK_GAP_MS + 30;
    expect(
      feed([
        [4, 0],
        [4, gap],
        [4, gap],
        [4, gap],
      ]),
    ).toEqual([1, 1, 1, 1]);
    expect(
      feed([
        [-4, 0],
        [-4, gap],
      ]),
    ).toEqual([-1, -1]);
  });

  it("a big notch gives its lines, the rest kept for the next", () => {
    // 120 px is 7 lines and 1 px over; two notches make 240 px: 14 lines
    // and 2 px over.
    const out = feed([
      [120, 0],
      [120, 200],
    ]);
    expect(out).toEqual([7, 7]);
    // A third makes 360 px: 21 lines and 3 px over.
    expect(
      sum(
        feed([
          [120, 0],
          [120, 200],
          [120, 200],
        ]),
      ),
    ).toBe(21);
  });

  it("a swipe moves by the lines its pixels make: none lost, none added", () => {
    // 100 events of 1.3 px a frame: 130 px, 7 lines and 11 px over, the
    // first line given at the first event.
    const out = feed(Array.from({ length: 100 }, () => [1.3, 16] as const));
    expect(out[0]).toBe(1);
    expect(sum(out)).toBe(Math.floor(130 / LINE));
    // Each line comes when the pixels reach it, never before but the first.
    let px = 0;
    let lines = 0;
    out.forEach((n, i) => {
      px += 1.3;
      lines += n;
      if (i > 0) expect(lines).toBeLessThanOrEqual(Math.max(1, px / LINE));
      expect(lines).toBeGreaterThanOrEqual(Math.floor(px / LINE + 1e-9));
    });
  });

  it("turning back is a tick the other way at once", () => {
    expect(
      feed([
        [10, 0],
        [-3, 16],
      ]),
    ).toEqual([1, -1]);
  });

  it("a pause forgives what a tick took ahead, not what was moved", () => {
    // 30 px: one line and 13 over; after a pause a 5 px tick makes 18: one.
    expect(
      feed([
        [30, 0],
        [5, 200],
      ]),
    ).toEqual([1, 1]);
    // 20 px over a swipe: one line and 3 over; a 15 px tick after a pause
    // makes 18 px: one line, not two.
    expect(
      feed([
        [10, 0],
        [10, 16],
        [15, 200],
      ]),
    ).toEqual([1, 0, 1]);
  });

  it("lines and pages are counted in lines", () => {
    expect(feed([[3, 0]], 1)).toEqual([3]);
    expect(feed([[1, 0]], 2)).toEqual([40]);
  });
});

describe("a momentum's tail in lines", () => {
  // The person: after a trackpad's momentum, tmux's copy mode snapped one
  // more line in as the motion had all but stopped ("シュッ"). Its pixels
  // are blended onto the line it stops on (`tailBias`): the last line comes
  // while the momentum still moves. Before, the last line came at an event
  // of 0.41 px (100 ms before the end) at the worst of these; now at 0.78.
  const swipe = oldSwipe;

  it("gives its last line while the momentum still moves", () => {
    for (const scale of [0.3, 0.5, 0.7, 1, 1.3])
      for (const seed of [1, 2, 3]) {
        const events = swipe(scale, seed);
        const w = new WheelLines();
        let last = -1;
        events.forEach(([d, at], i) => {
          if (w.lines(d, 0, LINE, 40, 1000 + at) !== 0) last = i;
        });
        expect(
          events[last]![0],
          `${String(scale)} × ${String(seed)}`,
        ).toBeGreaterThan(0.7);
      }
  });

  it("leaves a finger's pixels as they are: no line more or less", () => {
    const drag = Array.from({ length: 60 }, () => [3, 16] as const);
    expect(sum(feed(drag))).toBe(Math.floor((60 * 3) / LINE));
  });
});

/**
 * A tmux pane in copy mode, frame by frame: each line the wheel gives
 * scrolls the pane, and its picture glides in (`GLIDE_MS`, taken on at the
 * speed it has, as `copyShift` slides it). Where the display is each
 * frame, in px.
 */
function paneFrames(events: readonly WheelEvent[]): {
  frames: { t: number; at: number }[];
  lastLine: number;
} {
  const w = new WheelLines();
  let glide: Landing | undefined;
  let lines = 0;
  let lastLine = -Infinity;
  const queue = [...events];
  const frames: { t: number; at: number }[] = [];
  const end = events.at(-1)![1] + 600;
  for (let t = 0; t <= end; t += 16) {
    while (queue.length > 0 && queue[0]![1] <= t) {
      const [d, at] = queue.shift()!;
      const n = w.lines(d, 0, LINE, 40, at);
      if (n === 0) continue;
      lines += n;
      lastLine = at;
      glide =
        glide && !landingAt(glide, t).done
          ? reglide(glide, lines * LINE, t, w.glideMs)
          : glideOn((lines - n) * LINE, 0, lines * LINE, t - 16, w.glideMs);
    }
    frames.push({ t, at: glide ? landingAt(glide, t).pos : 0 });
  }
  return { frames, lastLine };
}

describe("a momentum's landing in a tmux pane", () => {
  const flicks: [string, WheelEvent[]][] = [
    ["a flick", macFlick({ seed: 1 })],
    ["a gentle flick", macFlick({ peak: 1.4, seed: 4 })],
    ["a hard flick", macFlick({ peak: 6, seed: 5 })],
    ["a slow decay", macFlick({ peak: 2.5, tau: 300, seed: 6 })],
    ["the old swipe", oldSwipe(0.7, 2)],
  ];
  for (const [name, events] of flicks)
    it(`slows continuously onto its last line as the momentum ends: ${name}`, () => {
      const { frames, lastLine } = paneFrames(events);
      const final = frames.at(-1)!.at;
      expect(final % LINE).toBe(0);
      // The last line comes while the momentum still moves, and its glide
      // is over by the time the momentum is, give or take a glide.
      const lastEvent = events.at(-1)![1];
      expect(lastLine).toBeLessThan(lastEvent);
      const stop = frames.find((f) => Math.abs(f.at - final) < 0.01)!.t;
      expect(stop).toBeLessThanOrEqual(lastEvent + GLIDE_MS);
      // Its last 150 ms only slow down: no line snapped in at the end.
      const end = frames.filter((f) => f.t >= stop - 150 && f.t <= stop);
      const v = end.slice(1).map((f, i) => f.at - end[i]!.at);
      for (let i = 1; i < v.length; i += 1)
        expect(v[i]!).toBeLessThanOrEqual(v[i - 1]! + 0.01);
      // And nothing moves after the momentum's last event but what was
      // already gliding: under a line.
      const atLast = frames.filter((f) => f.t <= lastEvent).at(-1)!.at;
      expect(final - atLast).toBeLessThan(LINE);
    });
});
