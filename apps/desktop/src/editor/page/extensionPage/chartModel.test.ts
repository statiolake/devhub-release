import { describe, expect, it } from "vitest";
import { niceScale, summarize } from "./chartModel";

describe("chart model", () => {
  it("rounds ticks to cover the range", () => {
    const s = niceScale(0.3, 9.2);
    expect(s.min).toBeLessThanOrEqual(0.3);
    expect(s.max).toBeGreaterThanOrEqual(9.2);
    expect(s.ticks).toEqual([0, 2, 4, 6, 8, 10]);
  });
  it("widens a flat range", () => {
    const s = niceScale(3, 3);
    expect(s.max).toBeGreaterThan(s.min);
  });
  it("summarizes series", () => {
    expect(
      summarize("line", "n", "ms", [
        {
          name: "a",
          points: [
            [1, 2],
            [2, 5],
          ],
        },
        { name: "b", points: [] },
      ]),
    ).toBe(
      "line chart of ms against n. a: 2 points, ms from 2 to 5; b: no points",
    );
  });
});
