// @vitest-environment jsdom

/** What a test leaves of React's `act` is over before the next one draws. */

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endActs } from "./reactActs.js";

afterEach(cleanup);

/** Draws, and says whether it was drawn at once, as `act` promises. */
const draws = () => {
  const drawn = render(<p>drawn</p>).container.textContent;
  cleanup();
  return drawn;
};

const turn = () => new Promise((next) => setTimeout(next, 0));

describe("what a test leaves of React's act", () => {
  it("is ended after it, and the code that waited for it stops there", async () => {
    let wentOn = false;
    void (async () => {
      await act(() => new Promise<void>(() => undefined));
      wentOn = true;
    })();
    await turn();
    // Every `act` is taken for one inside it, and draws nothing.
    expect(draws()).toBe("");
    await endActs();
    await turn();
    expect(wentOn).toBe(false);
    expect(draws()).toBe("drawn");
  });

  it("does no harm where two overlap: the first begun ends last", async () => {
    const ended: string[] = [];
    let answerFirst: () => void = () => undefined;
    const first = (async () => {
      await act(() => new Promise<void>((answer) => (answerFirst = answer)));
      ended.push("first");
    })();
    let answerSecond: () => void = () => undefined;
    const second = (async () => {
      await act(() => new Promise<void>((answer) => (answerSecond = answer)));
      ended.push("second");
    })();
    await turn();
    answerFirst();
    await turn();
    expect(ended).toEqual([]);
    answerSecond();
    await Promise.all([first, second]);
    expect(ended).toEqual(["second", "first"]);
    expect(draws()).toBe("drawn");
  });

  it("is the same where one was never awaited", async () => {
    // React says so once for all the files that share it: here, or before.
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    void act(async () => {});
    await turn();
    await endActs();
    said.mockRestore();
    expect(draws()).toBe("drawn");
  });
});
