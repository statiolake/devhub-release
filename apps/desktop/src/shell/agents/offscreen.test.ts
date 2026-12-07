import { describe, expect, it } from "vitest";
import { offscreen } from "./offscreen";

const view = { left: 0, top: 0, right: 100, bottom: 100 };
const at = (ref: string, x: number, y: number) => ({
  ref,
  left: x - 5,
  top: y - 5,
  right: x + 5,
  bottom: y + 5,
});

describe("the answers outside the view", () => {
  it("counts none while every node's middle is in view", () => {
    expect(
      offscreen(view, [at("t1", 50, 50), at("t2", 100, 0)]).counts,
    ).toEqual({});
  });

  it("counts each side, naming the nearest on it", () => {
    const found = offscreen(view, [
      at("t1", 50, 400),
      at("t2", 50, 200),
      at("t3", 50, -50),
      at("t4", -50, 50),
      at("t5", 300, 50),
    ]);
    expect(found.counts).toEqual({ bottom: 2, top: 1, left: 1, right: 1 });
    expect(found.nearest.bottom).toBe("t2");
  });

  it("counts a node past a corner once, for the edge it is farthest past", () => {
    expect(offscreen(view, [at("t1", 120, 300)]).counts).toEqual({ bottom: 1 });
  });
});
