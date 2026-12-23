// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PANE_MS, POINT_TO_POINT, Transition } from "./paneMotion";
import { runTogether } from "./paneGlide";

let frames: FrameRequestCallback[] = [];
const frame = (now: number) => {
  for (const one of frames.splice(0)) one(now);
};

function animation() {
  return { pause: vi.fn(), cancel: vi.fn(), currentTime: null } as unknown as {
    pause: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    currentTime: number | null;
  } & Animation;
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (one: FrameRequestCallback) =>
    frames.push(one),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a transition's one clock", () => {
  const ms = PANE_MS.structural;
  const start = () => {
    const [upper, lower] = [animation(), animation()];
    const element = document.createElement("div");
    const over = vi.fn();
    const run = runTogether(
      new Transition<string>(ms, []),
      [upper, lower],
      [
        {
          element,
          from: { sides: [0, 0, 100, 0], round: "8px" },
          to: { sides: [0, 0, 0, 0], round: "8px" },
        },
      ],
      over,
    );
    const clip = () =>
      Number(/^inset\(0px 0px ([\d.]+)px/u.exec(element.style.clipPath)?.[1]);
    return { upper, lower, element, over, run, clip };
  };

  it("puts every animation and clip at one progress, however late a frame", () => {
    const { upper, lower, run, clip } = start();
    expect(upper.pause).toHaveBeenCalled();
    expect(lower.pause).toHaveBeenCalled();
    expect(upper.currentTime).toBe(0);
    expect(clip()).toBe(100);
    // The first frame is the start, whenever it comes.
    frame(5_000);
    expect(run.elapsed()).toBe(0);
    for (const at of [16, 90, 95, 160]) {
      frame(5_000 + at);
      const progress = POINT_TO_POINT(at / ms);
      expect(run.elapsed()).toBe(at);
      expect(upper.currentTime).toBe(progress * ms);
      expect(lower.currentTime).toBe(upper.currentTime);
      expect(clip()).toBeCloseTo(100 * (1 - progress), 1);
    }
  });

  it("ends in one frame: nothing animated, nothing clipped", () => {
    const { upper, lower, element, over, run } = start();
    frame(0);
    frame(900);
    expect(run.elapsed()).toBe(ms);
    expect(upper.cancel).toHaveBeenCalledTimes(1);
    expect(lower.cancel).toHaveBeenCalledTimes(1);
    expect(element.style.clipPath).toBe("");
    expect(over).toHaveBeenCalledTimes(1);
    expect(frames).toEqual([]);
  });

  it("stopped on its way, a frame still asked for moves nothing", () => {
    const { upper, element, over, run } = start();
    frame(0);
    frame(40);
    run.stop();
    const at = upper.currentTime;
    frame(80);
    expect(upper.currentTime).toBe(at);
    expect(run.elapsed()).toBe(40);
    expect(element.style.clipPath).toBe("");
    expect(over).toHaveBeenCalledTimes(1);
  });
});
