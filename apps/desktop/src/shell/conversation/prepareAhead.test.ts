// @vitest-environment jsdom

/**
 * What the conversations one act can show next would open on, formatted
 * ahead: only while the page is quiet, one answer at a time, those of the
 * Workspace on view first, and each once for each time it changed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AHEAD_TREES, PrepareAhead, PREPARE_QUIET_MS } from "./prepareAhead";

/** Past the quiet and the wait for an idle page. */
const SOON = PREPARE_QUIET_MS + 100;

let ahead: PrepareAhead;
/** What was formatted, in order, and what ends the one under way. */
let formatted: string[];
let done: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  ahead = new PrepareAhead();
  formatted = [];
});
afterEach(() => {
  vi.useRealTimers();
});

function conversation(answers: readonly string[], near = false) {
  return ahead.add({
    near: () => near,
    answers: () => answers,
    format: (answer) => {
      formatted.push(answer);
      return new Promise<void>((resolve) => (done = resolve));
    },
  });
}

/** The answer under way is formatted, and the page idle again. */
async function next() {
  done();
  await vi.advanceTimersByTimeAsync(100);
}

describe("making ready what can be shown next", () => {
  it("formats one answer at a time, the Workspace on view first, and then stops", async () => {
    conversation(["far 1"]).changed();
    conversation(["near 2", "near 1"], true).changed();
    await vi.advanceTimersByTimeAsync(PREPARE_QUIET_MS - 1);
    expect(formatted).toEqual([]);
    await vi.advanceTimersByTimeAsync(SOON);
    expect(formatted).toEqual(["near 2"]);
    await next();
    await next();
    expect(formatted).toEqual(["near 2", "near 1", "far 1"]);
    await next();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["keydown", "pointerdown", "wheel", "touchstart"])(
    "asks for nothing more at a %s, until the page is quiet again",
    async (act) => {
      conversation(["2", "1"]).changed();
      await vi.advanceTimersByTimeAsync(SOON);
      window.dispatchEvent(new Event(act));
      await next();
      expect(formatted).toEqual(["2"]);
      await vi.advanceTimersByTimeAsync(SOON);
      expect(formatted).toEqual(["2", "1"]);
    },
  );

  it("asks for nothing while something arrives in a conversation", async () => {
    conversation(["1"]).changed();
    for (let at = 0; at < 10; at += 1) {
      await vi.advanceTimersByTimeAsync(PREPARE_QUIET_MS / 2);
      ahead.disturb();
    }
    expect(formatted).toEqual([]);
    await vi.advanceTimersByTimeAsync(SOON);
    expect(formatted).toEqual(["1"]);
  });

  it("reads a conversation again only when it changed, and one gone never", async () => {
    const answers = vi.fn((): readonly string[] => []);
    const format = vi.fn();
    const one = ahead.add({ near: () => false, answers, format });
    await vi.advanceTimersByTimeAsync(SOON);
    expect(answers).not.toHaveBeenCalled();
    one.changed();
    one.changed();
    await vi.advanceTimersByTimeAsync(SOON);
    expect(answers).toHaveBeenCalledOnce();
    one.changed();
    one.remove();
    await vi.advanceTimersByTimeAsync(SOON);
    expect(answers).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks for no more than its share of what is kept, of all of them together", async () => {
    const format = vi.fn();
    const answers = () =>
      Array.from({ length: (AHEAD_TREES * 2) / 3 }, (_, at) => String(at));
    for (let at = 0; at < 3; at += 1)
      ahead.add({ near: () => false, answers, format }).changed();
    await vi.advanceTimersByTimeAsync(SOON * 4);
    expect(format.mock.calls.length).toBeLessThanOrEqual(AHEAD_TREES);
    expect(format.mock.calls.length).toBeGreaterThan(AHEAD_TREES / 2);
  });
});
