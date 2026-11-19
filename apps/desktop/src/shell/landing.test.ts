import { describe, expect, it } from "vitest";
import {
  LAND_MIN_MS,
  aheadOf,
  easeOutLanding,
  glideOn,
  land,
  landMaxMs,
  landingAt,
  moved,
  reglide,
  retarget,
  type Landing,
} from "./landing";

/** The landing's place every `dt` ms from its start to its end. */
function path(l: Landing, dt = 1): number[] {
  const out: number[] = [];
  for (let t = l.start; t <= l.start + l.ms + dt; t += dt)
    out.push(landingAt(l, t).pos);
  return out;
}

describe("a landing", () => {
  it("leaves at the motion's speed and arrives at rest, exactly", () => {
    const l = land(0, 0.3, 60, 100);
    expect(landingAt(l, 100).pos).toBe(0);
    expect(landingAt(l, 100).vel).toBeCloseTo(0.3, 9);
    const end = landingAt(l, 100 + l.ms - 1e-6);
    expect(end.pos).toBeCloseTo(60, 4);
    expect(end.vel).toBeCloseTo(0, 4);
    expect(landingAt(l, 100 + l.ms)).toEqual({ pos: 60, vel: 0, done: true });
  });

  it("only slows down on the way, never back, never past", () => {
    for (const [v, d] of [
      [0.3, 60],
      [2, 15],
      [0.05, 15],
      [1, 7],
      [0.6, 120],
    ] as const) {
      const l = land(0, v, d, 0);
      const ps = path(l);
      for (let i = 1; i < ps.length; i += 1) {
        expect(ps[i]!).toBeGreaterThanOrEqual(ps[i - 1]! - 1e-9);
        expect(ps[i]!).toBeLessThanOrEqual(d + 1e-9);
      }
      // Its speed decreasing from the start, however slow the motion was:
      // never an ease in (the person: "最初よりも中間のほうが移動量が多い").
      let last = Infinity;
      for (let t = 0; t < l.ms; t += 1) {
        const { vel } = landingAt(l, t);
        expect(vel).toBeLessThanOrEqual(last + 1e-9);
        last = vel;
      }
    }
  });

  it("takes as long as its speed asks, within its bounds", () => {
    // 40 px at 0.3 px/ms: 2.5 times its mean speed's time, 333 ms.
    expect(land(0, 0.3, 40, 0).ms).toBeCloseTo(1000 / 3, 6);
    // 60 px: as long as 60 px may take.
    expect(land(0, 0.3, 60, 0).ms).toBe(landMaxMs(60));
    // A fast motion stopping a few pixels on: the shortest, as an ease-out.
    const quick = land(0, 5, 6, 0);
    expect(quick.ms).toBe(LAND_MIN_MS);
    expect(quick.slope).toBe(18);
    // From rest: the longest for its distance, leaving at once at 1.5
    // times its mean speed — not from no speed, which eased in.
    const still = land(0, 0, 15, 0);
    expect(still.ms).toBe(landMaxMs(15));
    expect(landingAt(still, 0).vel).toBeCloseTo((1.5 * 15) / still.ms, 9);
  });

  it("goes up as down, and a speed away from its target counts as none", () => {
    const up = land(0, -0.3, -60, 0);
    expect(landingAt(up, up.ms / 2).pos).toBeLessThan(0);
    expect(landingAt(up, 0).vel).toBeCloseTo(-0.3, 9);
    const against = land(0, 0.5, -15, 0);
    expect(landingAt(against, 0).vel).toBeCloseTo((-1.5 * 15) / against.ms, 9);
  });

  it("is retargeted from where and how fast it is: no jump in either", () => {
    const l = land(0, 0.4, 80, 0);
    const at = landingAt(l, 120);
    const r = retarget(l, 120, 120);
    const now = landingAt(r, 120);
    expect(now.pos).toBeCloseTo(at.pos, 9);
    expect(now.vel).toBeCloseTo(at.vel, 9);
    expect(landingAt(r, 120 + r.ms).pos).toBe(120);
  });

  it("is retargeted from rest at once, not eased in", () => {
    // Held at the edge of what is drawn, it goes on from there from rest:
    // its first frame is its fastest.
    const l = land(0, 0, 40, 0);
    const steps = [0, 16, 32, 48, 64, 80].map((t) => landingAt(l, t).pos);
    for (let i = 2; i < steps.length; i += 1)
      expect(steps[i]! - steps[i - 1]!).toBeLessThanOrEqual(
        steps[1]! - steps[0]! + 1e-9,
      );
  });

  it("moves with the frame it is measured in", () => {
    const l = moved(land(-30, 0.2, 0, 0), 20);
    expect(l.from).toBe(-10);
    expect(l.to).toBe(20);
  });

  it("from rest at its own pace is the ease-out cubic", () => {
    const l = easeOutLanding(10, 70, 0, 120);
    for (let t = 0; t <= 120; t += 7) {
      const s = t / 120;
      expect(landingAt(l, t).pos).toBeCloseTo(10 + 60 * (1 - (1 - s) ** 3), 9);
    }
  });

  it("of no distance is over at once", () => {
    expect(landingAt(land(40, 1, 40, 0), 0)).toEqual({
      pos: 40,
      vel: 0,
      done: true,
    });
  });
});

/** Its steps every 16 ms frame from its start to its end. */
function frames(l: Landing): number[] {
  const out: number[] = [];
  for (let t = l.start; t < l.start + l.ms + 16; t += 16)
    out.push(landingAt(l, t + 16).pos - landingAt(l, t).pos);
  return out;
}

describe("a wheel's glide", () => {
  it("covers a third of a notch in its first frame and only slows", () => {
    const l = glideOn(0, 0, 20, 0, 120);
    const steps = frames(l);
    expect(steps[0]! / 20).toBeGreaterThanOrEqual(0.3);
    expect(steps[0]! / 20).toBeLessThanOrEqual(0.4);
    for (const s of steps.slice(1))
      expect(s).toBeLessThanOrEqual(steps[0]! + 1e-9);
    for (let i = 1; i < steps.length; i += 1)
      expect(steps[i]!).toBeLessThanOrEqual(steps[i - 1]! + 1e-9);
    expect(landingAt(l, 120)).toEqual({ pos: 20, vel: 0, done: true });
  });

  it("taken on by the next notch never slows: no stall between them", () => {
    // A notch of 20 px, and the next at every point of its glide.
    for (let t = 16; t < 120; t += 16) {
      const l = glideOn(0, 0, 20, 0, 120);
      const before = landingAt(l, t).vel;
      const on = reglide(l, 40, t, 120);
      expect(landingAt(on, t).vel).toBeGreaterThanOrEqual(before - 1e-9);
      expect(landingAt(on, t).pos).toBeCloseTo(landingAt(l, t).pos, 9);
      // The step after the notch is at least the one before it.
      const last = landingAt(l, t).pos - landingAt(l, t - 16).pos;
      const next = landingAt(on, t + 16).pos - landingAt(on, t).pos;
      expect(next).toBeGreaterThanOrEqual(last - 1e-9);
    }
  });

  it("going faster than its ease-out leaves, is shortened to leave at its speed", () => {
    const l = glideOn(0, 2, 20, 0, 120);
    expect(l.ms).toBeCloseTo(30, 9);
    expect(landingAt(l, 0).vel).toBeCloseTo(2, 9);
  });

  it("of no distance is over at once", () => {
    expect(landingAt(glideOn(5, 1, 5, 0, 120), 0).done).toBe(true);
  });
});

describe("the place ahead", () => {
  it("rounds the way the motion goes, never back", () => {
    expect(aheadOf(31, 15, 1)).toBe(45);
    expect(aheadOf(31, 15, -1)).toBe(30);
    expect(aheadOf(-31, 15, 1)).toBe(-30);
    expect(aheadOf(-31, 15, -1)).toBe(-45);
    expect(aheadOf(30, 15, 1)).toBe(30);
    expect(aheadOf(30.00000001, 15, 1)).toBe(30);
    expect(aheadOf(37, 15, 0)).toBe(30);
  });
});
