/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { installRootFailureHandler, subscribeToUnhandled } from "./failure";
import type { AppErrorWire } from "../ipc/failure";

describe("the root failure handler and Chromium's ResizeObserver notice", () => {
  const seen: AppErrorWire[] = [];
  let stop = () => {};
  afterEach(() => {
    stop();
    seen.length = 0;
  });

  // The window listener cannot be removed: installed once for the file.
  installRootFailureHandler();
  function listen() {
    stop = subscribeToUnhandled((error) => seen.push(error));
  }

  it("does not report the deferred-notifications notice", () => {
    listen();
    window.dispatchEvent(
      new ErrorEvent("error", {
        message:
          "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    expect(seen).toEqual([]);
  });

  it("still reports every other error, even one with a similar message", () => {
    listen();
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "ResizeObserver loop limit exceeded",
      }),
    );
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "boom",
        error: new Error("boom"),
      }),
    );
    expect(seen).toHaveLength(2);
  });
});
