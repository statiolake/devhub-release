import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StartStanding, StartOptions } from "./pageStart";
import { CONNECTIONS, reach, ROUNDS_MS } from "./reach";

const SIGNED_IN: StartStanding = { kind: "signed-in" };

/**
 * Each request in turn gets what the next of `ways` does with it, a number
 * being the milliseconds it takes.
 */
function asked(...ways: ("dead" | "refused" | number)[]) {
  const requests: { signal: AbortSignal; timeoutMs: number }[] = [];
  const ask = ({
    timeoutMs = 0,
    signal,
  }: StartOptions): Promise<StartStanding> => {
    const way = ways[requests.length] ?? "dead";
    requests.push({ signal: signal as AbortSignal, timeoutMs });
    return new Promise((resolve) => {
      const failed = (silent: boolean) =>
        resolve({ kind: "unreachable", message: String(way), silent });
      signal?.addEventListener("abort", () => failed(false));
      if (way === "refused") failed(false);
      else if (way !== "dead" && way < timeoutMs)
        setTimeout(() => resolve(SIGNED_IN), way);
      else setTimeout(() => failed(true), timeoutMs);
    });
  };
  return { ask, requests };
}

const never = () => new AbortController().signal;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a question asked on several connections", () => {
  it("is answered by the first that is whole, and the others are given up", async () => {
    const { ask, requests } = asked("dead", "dead", 300, 80);
    const reached = reach(ask, never());
    await vi.advanceTimersByTimeAsync(80);
    expect(await reached).toEqual({ answer: SIGNED_IN, tookMs: 80 });
    expect(requests).toHaveLength(CONNECTIONS);
    // The one that answered is kept: it is whole.
    expect(requests.map(({ signal }) => signal.aborted)).toEqual([
      true,
      true,
      true,
      false,
      true,
      true,
    ]);
  });

  it("is asked again on new ones, with longer to answer, when all of them were dead", async () => {
    const dead = Array.from({ length: CONNECTIONS }, () => "dead" as const);
    const { ask, requests } = asked(...dead, 1_200);
    const reached = reach(ask, never());
    await vi.advanceTimersByTimeAsync(ROUNDS_MS[0] + 1_200);
    expect(await reached).toEqual({ answer: SIGNED_IN, tookMs: 1_200 });
    expect(requests).toHaveLength(2 * CONNECTIONS);
    expect(requests.at(-1)?.timeoutMs).toBe(ROUNDS_MS[1]);
  });

  it("fails at once when it is refused, and after the last round when nobody answers", async () => {
    const refused = Array.from(
      { length: CONNECTIONS },
      () => "refused" as const,
    );
    const no = asked(...refused);
    expect((await reach(no.ask, never())).answer.kind).toBe("unreachable");
    expect(no.requests).toHaveLength(CONNECTIONS);

    const silent = asked();
    let settled = false;
    const reached = reach(silent.ask, never()).finally(() => (settled = true));
    const all = ROUNDS_MS.reduce((sum, each) => sum + each, 0);
    await vi.advanceTimersByTimeAsync(all - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await reached).answer).toMatchObject({ silent: true });
    expect(silent.requests).toHaveLength(ROUNDS_MS.length * CONNECTIONS);
  });

  it("is called off whole", async () => {
    const { ask, requests } = asked();
    const off = new AbortController();
    const reached = reach(ask, off.signal);
    off.abort();
    expect((await reached).answer.kind).toBe("unreachable");
    expect(requests).toHaveLength(CONNECTIONS);
    expect(requests.every(({ signal }) => signal.aborted)).toBe(true);
  });
});
