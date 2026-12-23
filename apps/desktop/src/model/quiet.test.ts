import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Quiet, TYPING_QUIET_MS } from "./quiet.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the wait of a question that came up by itself", () => {
  it("is over once no key has come for its length, and once only", () => {
    const passed = vi.fn();
    new Quiet(passed);
    vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
    expect(passed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TYPING_QUIET_MS);
    expect(passed).toHaveBeenCalledTimes(1);
  });

  it("begins again at every key", () => {
    const passed = vi.fn();
    const quiet = new Quiet(passed);
    for (let typed = 0; typed < 10; typed += 1) {
      vi.advanceTimersByTime(TYPING_QUIET_MS - 1);
      quiet.key();
    }
    expect(passed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(TYPING_QUIET_MS);
    expect(passed).toHaveBeenCalledTimes(1);
  });

  it("stands still while stopped, however long", () => {
    const passed = vi.fn();
    const quiet = new Quiet(passed);
    quiet.stop();
    vi.advanceTimersByTime(TYPING_QUIET_MS * 100);
    expect(passed).not.toHaveBeenCalled();
    quiet.key();
    vi.advanceTimersByTime(TYPING_QUIET_MS);
    expect(passed).toHaveBeenCalledTimes(1);
  });
});
