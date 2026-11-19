/**
 * The zoom's arithmetic, which is the whole of what it decides.
 *
 * Everything else about the feature is plumbing: which key, which page, which
 * file. Which scale the pages end up at is decided here and nowhere else, so
 * the ladder, the ends and the reset are asserted against the one function
 * each.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  TERMINAL_ZOOM_NONE,
  TERMINAL_ZOOM_STEPS,
  isTerminalZoomPercent,
  nearestTerminalZoomPercent,
  nextTerminalZoomPercent,
  terminalZoomFactor,
  terminalZoomFromOffset,
} from "./terminalZoom.js";

/** Zoom from none, one direction, n times. */
function after(direction: "in" | "out" | "reset", times: number): number {
  let percent = TERMINAL_ZOOM_NONE;
  for (let i = 0; i < times; i += 1) {
    percent = nextTerminalZoomPercent(percent, direction);
  }
  return percent;
}

describe("the Agent panes' zoom", () => {
  it("steps along the ladder, in both directions", () => {
    expect(after("in", 1)).toBe(110);
    expect(after("in", 3)).toBe(150);
    expect(after("out", 1)).toBe(90);
    expect(after("out", 2)).toBe(80);
  });

  it("stops at the ends of the ladder", () => {
    expect(after("in", 100)).toBe(200);
    expect(after("out", 100)).toBe(67);
  });

  /** An end is an index that stops, so the way back is one key away. */
  it("comes straight back from an end on the first step the other way", () => {
    expect(nextTerminalZoomPercent(after("in", 100), "out")).toBe(175);
    expect(nextTerminalZoomPercent(after("out", 100), "in")).toBe(75);
  });

  it("resets to no zoom from anywhere", () => {
    for (const step of TERMINAL_ZOOM_STEPS) {
      expect(nextTerminalZoomPercent(step, "reset")).toBe(TERMINAL_ZOOM_NONE);
    }
  });

  it("is a page zoom factor, and only for a step", () => {
    expect(terminalZoomFactor(150)).toBe(1.5);
    expect(terminalZoomFactor(100)).toBe(1);
    expect(terminalZoomFactor(133)).toBe(1);
    expect(isTerminalZoomPercent(100)).toBe(true);
    expect(isTerminalZoomPercent(133)).toBe(false);
    expect(isTerminalZoomPercent(Number.NaN)).toBe(false);
  });

  /**
   * The ladder is the clamp, and it reaches past the 9–24 px the pixel
   * offset allowed at the default 13 px.
   */
  it("reaches at least the sizes the pixel offset could", () => {
    const smallest = (13 * (TERMINAL_ZOOM_STEPS[0] ?? 0)) / 100;
    const largest = (13 * (TERMINAL_ZOOM_STEPS.at(-1) ?? 0)) / 100;
    expect(smallest).toBeLessThanOrEqual(MIN_TERMINAL_FONT_SIZE);
    expect(largest).toBeGreaterThanOrEqual(MAX_TERMINAL_FONT_SIZE);
  });

  it("moves a version-9 offset to the nearest step", () => {
    expect(terminalZoomFromOffset(0)).toBe(100);
    expect(terminalZoomFromOffset(7)).toBe(150);
    expect(terminalZoomFromOffset(-4)).toBe(67);
    expect(nearestTerminalZoomPercent(9)).toBe(200);
  });
});
