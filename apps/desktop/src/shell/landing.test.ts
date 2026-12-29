import { describe, expect, it } from "vitest";
import { glideOn, landingAt, moved, reglide, type Landing } from "./landing";

it("a landing moves with the frame it is measured in", () => {
  const l = moved(glideOn(-30, 0.2, 0, 0, 120), 20);
  expect(l.from).toBe(-10);
  expect(l.to).toBe(20);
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
