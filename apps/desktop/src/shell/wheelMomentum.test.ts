import { seeded } from "../model/random.testKit";
import { describe, expect, it } from "vitest";
import {
  TAIL_BIAS,
  WheelMomentum,
  aheadOf,
  landingLine,
  tailBias,
} from "./wheelMomentum";
import { macFlick } from "./wheelMomentum.fixture";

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

describe("a landing line", () => {
  it("is the nearest to the stop, never behind the motion", () => {
    expect(landingLine(5, 20, 1, 20)).toBe(20);
    expect(landingLine(5, 40, 1, 20)).toBe(40);
    // Nearer the one behind: the next one ahead instead.
    expect(landingLine(25, 2, 1, 20)).toBe(40);
    expect(landingLine(-25, -2, -1, 20)).toBe(-40);
    // On one, with nothing to come: that one.
    expect(landingLine(40, 0.1, 1, 20)).toBe(40);
  });
});

describe("a tail's bias", () => {
  it("puts the predicted stop on the line, within its bounds", () => {
    // From 3 with 10 + 30 to come (43): onto 40.
    const k = tailBias(3, 10, 30, 1, 20);
    expect(3 + 40 * k).toBeCloseTo(40);
    expect(tailBias(0, 1, 100, 1, 20)).toBeLessThanOrEqual(TAIL_BIAS.hi);
    expect(tailBias(0, 1, 100, 1, 20)).toBeGreaterThanOrEqual(TAIL_BIAS.lo);
  });

  it("never passes the line with the event that reaches it", () => {
    const k = tailBias(19.8, 0.5, 0.1, 1, 20);
    expect(19.8 + 0.5 * k).toBeCloseTo(20);
  });

  it("moves nothing once on its line, and for whole lines nearer the shown one", () => {
    expect(tailBias(20, 0.3, 0.1, 1, 20)).toBe(0);
    expect(tailBias(4, 0.3, 1, 1, 20, true)).toBe(0);
    expect(tailBias(4, 0.3, 1, 1, 20)).toBeGreaterThan(0);
  });
});

describe("a momentum's stop", () => {
  for (const tau of [150, 220, 300])
    it(`is predicted from its decay (τ ${String(tau)} ms)`, () => {
      const events = macFlick(seeded(3), { tau });
      const m = new WheelMomentum();
      let moved = 0;
      const total = events.reduce((s, [d]) => s + d, 0);
      const errors: number[] = [];
      events.forEach(([d, at], i) => {
        m.feed(d, at, i === 0);
        moved += d;
        if (m.momentum && i > 24) errors.push(m.remaining() - (total - moved));
      });
      expect(m.momentum).toBe(true);
      // Within a fifth once the momentum is under way (150 ms), and all but
      // exact at its end.
      expect(Math.max(...errors.map(Math.abs))).toBeLessThan(0.2 * total);
      expect(Math.abs(errors.at(-1)!)).toBeLessThan(1.5);
    });

  it("tells a finger's lift and a momentum dying away", () => {
    const m = new WheelMomentum();
    for (let i = 0; i < 10; i += 1) m.feed(20, i * 16, i === 0);
    expect(m.momentum).toBe(false);
    m.feed(18, 9 * 16 + 40, false);
    expect(m.momentum).toBe(true);
    const drag = new WheelMomentum();
    for (let i = 0; i < 30; i += 1) drag.feed(3, i * 16, i === 0);
    expect(drag.momentum).toBe(false);
    expect(drag.velocity()).toBeCloseTo(3 / 16, 2);
  });
});
