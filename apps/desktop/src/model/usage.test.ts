/** The plan's windows, in words. */

import { describe, it, expect } from "vitest";
import { withRateLimits, usageWindow } from "./usage.js";

describe("rate-limit windows", () => {
  it("replace a window of the same name and keep one a report leaves out", () => {
    const five = {
      window: "5-hour",
      durationMinutes: 300,
      usedPercent: 10,
      resetsAt: 1,
    };
    const seven = {
      window: "7-day",
      durationMinutes: 10080,
      usedPercent: 50,
      resetsAt: 2,
    };
    const later = { ...five, usedPercent: 60 };
    expect(
      withRateLimits(withRateLimits(undefined, [five, seven]), [later]),
    ).toEqual([later, seven]);
  });

  it("are named by their length", () => {
    expect(usageWindow(300).window).toBe("5-hour");
    expect(usageWindow(10080).window).toBe("7-day");
    expect(usageWindow(90).window).toBe("90-minute");
    expect(usageWindow(10080, "Opus").window).toBe("7-day Opus");
    expect(usageWindow("primary").window).toBe("primary");
  });
});
