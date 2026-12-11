/**
 * The one tooltip's state: what is up, how big its box came out, and the
 * grace a row's leave gets before the tooltip comes down, so the pointer
 * can reach the box (which holds links).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hideTooltip,
  RELEASE_GRACE_MS,
  releaseTooltip,
  resetTooltipForTests,
  setTooltipSize,
  showTooltip,
  tooltipPlacement,
  tooltipPointerIs,
  tooltipRequest,
  watchTooltip,
} from "./tooltipState";

const ROW = { x: 8, y: 120, width: 232, height: 28 };
const NEXT_ROW = { x: 8, y: 148, width: 232, height: 28 };

function up(anchor = ROW, text = "widget") {
  showTooltip({ lines: [{ text }], anchor });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  resetTooltipForTests();
  vi.useRealTimers();
});

describe("the tooltip", () => {
  it("has no placement until the box says how big it came out", () => {
    up();
    expect(tooltipRequest()?.anchor).toEqual(ROW);
    expect(tooltipPlacement()).toBeUndefined();
    setTooltipSize({ width: 220.2, height: 34 });
    expect(tooltipPlacement()).toEqual({
      anchor: ROW,
      size: { width: 221, height: 34 },
    });
  });

  it("answers the same placement until something changes", () => {
    up();
    setTooltipSize({ width: 220, height: 34 });
    const first = tooltipPlacement();
    expect(tooltipPlacement()).toBe(first);
    setTooltipSize({ width: 220, height: 34 });
    expect(tooltipPlacement()).toBe(first);
  });

  it("replaces the tooltip that is up rather than stacking another", () => {
    up(ROW, "first");
    up(NEXT_ROW, "second");
    expect(tooltipRequest()).toEqual({
      lines: [{ text: "second" }],
      anchor: NEXT_ROW,
    });
  });

  it("forgets its size when it goes down", () => {
    up();
    setTooltipSize({ width: 220, height: 34 });
    hideTooltip();
    expect(tooltipRequest()).toBeUndefined();
    up();
    expect(tooltipPlacement()).toBeUndefined();
  });

  it("does nothing when told to hide while nothing is up", () => {
    const listener = vi.fn();
    watchTooltip(listener);
    hideTooltip();
    expect(listener).not.toHaveBeenCalled();
  });

  describe("when the pointer leaves the row", () => {
    it("stays up for the grace, and comes down at the end of it", () => {
      up();
      releaseTooltip();
      vi.advanceTimersByTime(RELEASE_GRACE_MS - 1);
      expect(tooltipRequest()).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(tooltipRequest()).toBeUndefined();
    });

    it("stays up when the pointer arrives in the box within the grace", () => {
      up();
      releaseTooltip();
      tooltipPointerIs(true);
      vi.advanceTimersByTime(RELEASE_GRACE_MS * 4);
      expect(tooltipRequest()).toBeDefined();
    });

    it("comes down at once when the pointer leaves the box", () => {
      up();
      releaseTooltip();
      tooltipPointerIs(true);
      tooltipPointerIs(false);
      expect(tooltipRequest()).toBeUndefined();
    });

    it("keeps it up when the enter arrived before the leave did", () => {
      up();
      tooltipPointerIs(true);
      releaseTooltip();
      vi.advanceTimersByTime(RELEASE_GRACE_MS * 4);
      expect(tooltipRequest()).toBeDefined();
    });

    it("comes down at once when something else takes it down, grace or no", () => {
      up();
      releaseTooltip();
      hideTooltip();
      expect(tooltipRequest()).toBeUndefined();
    });

    it("comes down at once even while the pointer is in the box", () => {
      up();
      tooltipPointerIs(true);
      hideTooltip();
      expect(tooltipRequest()).toBeUndefined();
    });

    it("does not take the next row's tooltip down with the last one's grace", () => {
      up(ROW, "first");
      releaseTooltip();
      vi.advanceTimersByTime(RELEASE_GRACE_MS - 10);
      up(NEXT_ROW, "second");
      vi.advanceTimersByTime(RELEASE_GRACE_MS * 4);
      expect(tooltipRequest()?.anchor).toEqual(NEXT_ROW);
    });

    it("forgets where the pointer was once the tooltip has gone", () => {
      up();
      tooltipPointerIs(true);
      hideTooltip();
      up(NEXT_ROW);
      releaseTooltip();
      vi.advanceTimersByTime(RELEASE_GRACE_MS);
      expect(tooltipRequest()).toBeUndefined();
    });

    it("does nothing when released while nothing is up", () => {
      const listener = vi.fn();
      watchTooltip(listener);
      releaseTooltip();
      vi.advanceTimersByTime(RELEASE_GRACE_MS * 4);
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
