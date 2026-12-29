import { seeded } from "../../model/random.testKit";
import { describe, expect, it } from "vitest";
import { TICK_GAP_MS, WheelLines } from "./wheelLines";
import { glideOn, landingAt, reglide, type Landing } from "../landing";
import { GLIDE_MS } from "./scrollGlide";
import { macFlick, oldSwipe, type WheelEvent } from "../wheelMomentum.fixture";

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
  it("gives its last line while the momentum still moves", () => {
    for (const scale of [0.3, 0.5, 0.7, 1, 1.3])
      for (const seed of [1, 2, 3]) {
        const events = oldSwipe(scale, seeded(seed));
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

/** The first frame at its last place. */
function stopOf(frames: readonly { t: number; at: number }[]): number {
  const final = frames.at(-1)!.at;
  return frames.find((f) => Math.abs(f.at - final) < 0.01)!.t;
}

/**
 * How long after a momentum's last event its last line may still glide in:
 * it glides as long as the momentum was read to take to its stop, and one of
 * uneven events is read to take longer than it does.
 */
const LATEST_MS = 3 * GLIDE_MS;

describe("a momentum's landing in a tmux pane", () => {
  it("is over with the momentum, give or take a glide, for most", () => {
    const seeds = Array.from({ length: 100 }, (_, at) => at + 1);
    for (const [events, most] of [
      [(seed: number) => macFlick(seeded(seed)), 10],
      [(seed: number) => macFlick(seeded(seed), { peak: 1.4 }), 10],
      [(seed: number) => oldSwipe(0.7, seeded(seed)), 25],
    ] as const) {
      const late = seeds
        .map(events)
        .map((one) => stopOf(paneFrames(one).frames) - one.at(-1)![1])
        .filter((ms) => ms > GLIDE_MS);
      expect(late.length).toBeLessThanOrEqual(most);
      expect(Math.max(...late)).toBeLessThanOrEqual(LATEST_MS);
    }
  });

  const flicks: [string, WheelEvent[]][] = [
    ["a flick", macFlick(seeded(1))],
    ["a gentle flick", macFlick(seeded(4), { peak: 1.4 })],
    ["a hard flick", macFlick(seeded(5), { peak: 6 })],
    ["a slow decay", macFlick(seeded(6), { peak: 2.5, tau: 300 })],
    ["the old swipe", oldSwipe(0.7, seeded(2))],
  ];
  for (const [name, events] of flicks)
    it(`slows continuously onto its last line as the momentum ends: ${name}`, () => {
      const { frames, lastLine } = paneFrames(events);
      const final = frames.at(-1)!.at;
      expect(final % LINE).toBe(0);
      // The last line comes while the momentum still moves.
      const lastEvent = events.at(-1)![1];
      expect(lastLine).toBeLessThan(lastEvent);
      const stop = stopOf(frames);
      expect(stop).toBeLessThanOrEqual(lastEvent + LATEST_MS);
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

/**
 * The person: a scroll moved, then a correction followed ("it lands
 * slightly off and snaps"). A momentum's lead (`WheelMomentum.ahead`) gave
 * lines ahead of its pixels, and when the prediction fell — right after
 * the lift, its speed had been taken as the whole gap's pixels over one
 * frame — the lines taken ahead were given back: lines the other way, each
 * a tmux scroll back. On these flicks, 68 % of them moved the pane back.
 */
describe("a movement never scrolls back", () => {
  const flicks: [string, WheelEvent[]][] = [];
  for (const seed of [1, 2, 3, 4, 5])
    for (const peak of [0.8, 1.4, 3, 6])
      for (const tau of [120, 220, 320])
        for (const lift of [16, 33, 60])
          for (const dir of [1, -1])
            flicks.push([
              `peak ${String(peak)} τ ${String(tau)} lift ${String(lift)} seed ${String(seed)} dir ${String(dir)}`,
              macFlick(seeded(seed), { peak, tau, lift, dir }),
            ]);
  for (const seed of [1, 2, 3])
    for (const scale of [0.3, 0.7, 1, 1.5])
      flicks.push([
        `the old swipe ${String(scale)}`,
        oldSwipe(scale, seeded(seed)),
      ]);

  it("gives no line against the way it goes", () => {
    for (const line of [13, 17, 20])
      for (const [name, events] of flicks) {
        const dir = Math.sign(events[0]![0]);
        const w = new WheelLines();
        for (const [d, at] of events) {
          const n = w.lines(d, 0, line, 40, 1000 + at);
          expect(
            n * dir,
            `${name}, ${String(line)} px a line`,
          ).toBeGreaterThanOrEqual(0);
        }
      }
  });

  it("glides the pane one way only, frame by frame", () => {
    for (const [name, events] of flicks) {
      const dir = Math.sign(events[0]![0]);
      const { frames } = paneFrames(events);
      for (let i = 1; i < frames.length; i += 1)
        expect(
          dir * (frames[i]!.at - frames[i - 1]!.at),
          `${name} at ${String(frames[i]!.t)} ms`,
        ).toBeGreaterThanOrEqual(-0.01);
    }
  });

  it("a gentle flick that went 14 lines up at the lift, then 7 back", () => {
    // The momentum's first event carried 33 ms of pixels; read as one
    // frame's, its lead was 146 px. Now its speed is the gap's.
    const w = new WheelLines();
    const out = macFlick(seeded(1), { peak: 0.8, tau: 220, lift: 33 }).map(
      ([d, at]) => w.lines(d, 0, 13, 40, 1000 + at),
    );
    expect(out.every((n) => n >= 0)).toBe(true);
    expect(Math.max(...out)).toBeLessThan(14);
  });
});
