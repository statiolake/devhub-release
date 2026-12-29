import { seeded } from "../../model/random.testKit";
import { describe, expect, it } from "vitest";
import { BELOW_ROWS } from "../../ipc/terminalControl";
import { macFlick, notches, type WheelEvent } from "../wheelMomentum.fixture";
import {
  isNotch,
  wheelAim,
  WheelKind,
  wheelPixels,
  WheelsOwed,
} from "./wheelPixels";

const LINE = 17;
const ROWS = 30;

describe("which wheel events are a mouse's notches", () => {
  it("a trackpad's pixels are followed", () => {
    expect(isNotch({ deltaY: 3, deltaMode: 0 })).toBe(false);
    expect(isNotch({ deltaY: -0.5, deltaMode: 0, wheelDeltaY: 1.5 })).toBe(
      false,
    );
    // Chromium's trackpad: wheelDeltaY is −3 × deltaY, a multiple of 120 or not.
    expect(isNotch({ deltaY: -40, deltaMode: 0, wheelDeltaY: 120 })).toBe(
      false,
    );
  });

  it("lines, pages, a notch's size or a notch's count are a notch", () => {
    expect(isNotch({ deltaY: 1, deltaMode: 1 })).toBe(true);
    expect(isNotch({ deltaY: 1, deltaMode: 2 })).toBe(true);
    expect(isNotch({ deltaY: 120, deltaMode: 0 })).toBe(true);
    // A Mac's slowly turned notch: 4 px, one notch of 120.
    expect(isNotch({ deltaY: 4, deltaMode: 0, wheelDeltaY: -120 })).toBe(true);
  });

  it("a notch moves at least a row, by its own pixels; a trackpad by its own", () => {
    expect(
      wheelPixels(
        { deltaY: 4, deltaMode: 0, wheelDeltaY: -120 },
        isNotch({ deltaY: 4, deltaMode: 0, wheelDeltaY: -120 }),
        LINE,
        ROWS,
      ),
    ).toBe(LINE);
    expect(
      wheelPixels(
        { deltaY: 120, deltaMode: 0 },
        isNotch({ deltaY: 120, deltaMode: 0 }),
        LINE,
        ROWS,
      ),
    ).toBe(120);
    expect(
      wheelPixels(
        { deltaY: -3, deltaMode: 1 },
        isNotch({ deltaY: -3, deltaMode: 1 }),
        LINE,
        ROWS,
      ),
    ).toBe(-3 * LINE);
    expect(
      wheelPixels(
        { deltaY: 1, deltaMode: 2 },
        isNotch({ deltaY: 1, deltaMode: 2 }),
        LINE,
        ROWS,
      ),
    ).toBe(ROWS * LINE);
    expect(
      wheelPixels(
        { deltaY: 2.5, deltaMode: 0 },
        isNotch({ deltaY: 2.5, deltaMode: 0 }),
        LINE,
        ROWS,
      ),
    ).toBe(2.5);
  });
});

describe("a movement keeps the kind its first event had", () => {
  it("every event of a flick is followed, its fast ones a notch's size included", () => {
    for (const seed of [1, 3, 5]) {
      const kind = new WheelKind();
      const events = macFlick(seeded(seed), { peak: 6 });
      expect(events.some(([px]) => Math.abs(px) >= 50)).toBe(true);
      expect(
        events.filter(([px, at]) =>
          kind.notch({ deltaY: px, deltaMode: 0 }, at),
        ),
      ).toEqual([]);
    }
  });

  it("a wheel's notches are each a notch, however close", () => {
    const kind = new WheelKind();
    expect(
      notches(4, 120, 20).map(([px, at]) =>
        kind.notch({ deltaY: px, deltaMode: 0 }, at),
      ),
    ).toEqual([true, true, true, true]);
  });
});

describe("the wheel's rest and the lines it asks for", () => {
  const deep = { top: 500, back: 500 };

  it("a move inside the rows drawn asks for nothing", () => {
    expect(wheelAim(0, 5, deep, 0, LINE)).toEqual({ rest: 5, lines: 0 });
    expect(wheelAim(5, 3, deep, 0, LINE)).toEqual({ rest: 8, lines: 0 });
  });

  it("going down keeps the row it reaches next drawn: the view a row ahead", () => {
    // Past a row below the grid's top: the view moves one on.
    expect(wheelAim(10, 10, deep, 0, LINE)).toEqual({ rest: 20, lines: 1 });
    // Already asked for: nothing more.
    expect(wheelAim(10, 10, deep, 1, LINE)).toEqual({ rest: 20, lines: 0 });
  });

  it("going up keeps a row above the display drawn", () => {
    expect(wheelAim(0, -3, deep, 0, LINE)).toEqual({ rest: -3, lines: -2 });
    expect(wheelAim(-3, -3, deep, -2, LINE)).toEqual({ rest: -6, lines: 0 });
  });

  it("stays within the history: its top and its bottom", () => {
    expect(wheelAim(0, -100, { top: 2, back: 0 }, 0, LINE)).toEqual({
      rest: -2 * LINE,
      lines: -2,
    });
    expect(wheelAim(0, 40, { top: 9, back: 0 }, 0, LINE)).toEqual({
      rest: 0,
      lines: 0,
    });
  });
});

describe("frames count the lines asked", () => {
  it("each frame takes the wheels it says, in order", () => {
    const owed = new WheelsOwed();
    owed.ask(-2);
    owed.ask(-1);
    expect(owed.owed).toBe(-3);
    owed.took(1);
    expect(owed.owed).toBe(-1);
    owed.took(5);
    expect(owed.owed).toBe(0);
  });
});

/**
 * A view of `rows` rows over a history, its frames coming back an event
 * after the wheel asked (a round trip): each event, the page's rest, the
 * engine's view and the lines asked.
 */
function run(events: readonly WheelEvent[], start = 1000, history = 5000) {
  const last = history - ROWS;
  let top = start;
  let rest = 0;
  const owed = new WheelsOwed();
  let inFlight: number[] = [];
  const asked: number[] = [];
  const drawable: boolean[] = [];
  let total = 0;
  const deliver = () => {
    for (const lines of inFlight) {
      const to = Math.max(0, Math.min(last, top + lines));
      rest -= (to - top) * LINE;
      top = to;
      owed.took(1);
    }
    inFlight = [];
  };
  for (const [px] of events) {
    deliver();
    total += px;
    const aimed = wheelAim(
      rest,
      px,
      { top, back: last - top },
      owed.owed,
      LINE,
    );
    rest = aimed.rest;
    if (aimed.lines !== 0) {
      owed.ask(aimed.lines);
      inFlight.push(aimed.lines);
      asked.push(aimed.lines);
    }
    const below = Math.min(BELOW_ROWS, last - top);
    drawable.push(rest >= 0 && rest <= below * LINE);
  }
  deliver();
  return { top, rest, asked, drawable, total, at: top * LINE + rest };
}

describe("a trackpad followed to the pixel", () => {
  const flicks: [string, WheelEvent[]][] = [
    ["a flick down", macFlick(seeded(3))],
    ["a flick up", macFlick(seeded(7), { dir: -1 })],
    ["a gentle flick", macFlick(seeded(11), { peak: 0.6 })],
    ["a hard flick", macFlick(seeded(5), { peak: 6 })],
  ];

  for (const [name, events] of flicks) {
    it(`loses no pixel and asks only the way it goes: ${name}`, () => {
      const r = run(events);
      expect(r.at).toBeCloseTo(1000 * LINE + r.total, 6);
      const dir = Math.sign(r.total);
      expect(r.asked.every((lines) => Math.sign(lines) === dir)).toBe(true);
      // Every line asked is a row it went through: none back and forth.
      expect(r.asked.reduce((a, b) => a + b, 0)).toBe(r.top - 1000);
      // At rest the grid alone draws it, between two rows.
      expect(r.rest).toBeGreaterThanOrEqual(0);
      expect(r.rest).toBeLessThanOrEqual(BELOW_ROWS * LINE);
    });
  }

  it("rests where it stops, not on a row", () => {
    const r = run([
      [5, 0],
      [3, 16],
    ]);
    expect(r.at).toBe(1000 * LINE + 8);
    expect(r.rest).toBe(8);
    expect(r.asked).toEqual([]);
  });

  it("stops at the history's ends, and its bottom is a whole row", () => {
    const up = run(macFlick(seeded(3), { dir: -1, peak: 8 }), 20);
    expect(up.at).toBe(0);
    const down = run(macFlick(seeded(3), { peak: 8 }), 5000 - ROWS - 20);
    expect(down.rest).toBe(0);
    expect(down.top).toBe(5000 - ROWS);
  });

  it("a slow drag within a row is drawn by the grid as it is, frame by frame", () => {
    const r = run(Array.from({ length: 12 }, (_, i) => [1, i * 16] as const));
    expect(r.drawable.every(Boolean)).toBe(true);
  });
});

describe("a mouse's notches", () => {
  it("each moves its pixels, and rests where they end", () => {
    const px = wheelPixels(
      { deltaY: 120, deltaMode: 0 },
      isNotch({ deltaY: 120, deltaMode: 0 }),
      LINE,
      ROWS,
    );
    const r = run(notches(3, px, 80));
    expect(r.at).toBe(1000 * LINE + 360);
    expect(r.rest).toBe(360 - 21 * LINE);
  });
});
