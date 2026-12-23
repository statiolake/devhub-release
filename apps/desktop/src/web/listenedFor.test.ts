import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listenedFor } from "./listenedFor";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a limit on silence", () => {
  it("runs out once the page has listened for that long, and once", () => {
    const over = vi.fn();
    listenedFor(5_000, over);
    vi.advanceTimersByTime(4_999);
    expect(over).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(over).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(over).toHaveBeenCalledTimes(1);
  });

  it("is called off", () => {
    const over = vi.fn();
    const callOff = listenedFor(1_000, over);
    vi.advanceTimersByTime(900);
    callOff();
    vi.advanceTimersByTime(60_000);
    expect(over).not.toHaveBeenCalled();
  });

  it("does not count the time the page was held up in: what came then is heard first", async () => {
    vi.useRealTimers();
    const heard: string[] = [];
    const over = new Promise<void>((resolve) => {
      listenedFor(750, () => {
        heard.push("over");
        resolve();
      });
    });
    // Held up for longer than the limit, with an answer that came meanwhile.
    const until = Date.now() + 900;
    while (Date.now() < until);
    setTimeout(() => heard.push("answer"), 20);
    await over;
    expect(heard).toEqual(["answer", "over"]);
  });
});
