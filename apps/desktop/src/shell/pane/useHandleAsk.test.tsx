// @vitest-environment jsdom

/**
 * What the pointer asks of the panes (`useHandleAsk.ts`): which one it is in
 * (that pane's grip shows in the gap), and whose handle opens. The places
 * themselves are `handleZone.test.ts`'s.
 */

import { aPaneId } from "../../model/ids.testKit";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HANDLE_REST_MS } from "./handleZone";
import { useHandleAsk } from "./useHandleAsk";

/** Two cards side by side, 8 apart; the right one shows a web page. */
const PANES = new Map([
  [aPaneId("left"), { x: 8, y: 36, width: 240, height: 600 }],
  [aPaneId("web"), { x: 256, y: 36, width: 240, height: 600 }],
]);
const IN_LEFT = { clientX: 100, clientY: 300 };
const IN_WEB = { clientX: 300, clientY: 300 };
/** In the gap between them, by the left card's top right corner. */
const CORNER = { clientX: 252, clientY: 60 };
/** In the same gap, lower down: the divider alone. */
const DIVIDER = { clientX: 252, clientY: 300 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function asking() {
  const root = { current: document.body };
  const { result } = renderHook(() =>
    useHandleAsk(root, PANES, (paneId) => paneId === "web"),
  );
  const at =
    (type: string, on: EventTarget = document.body) =>
    (init: MouseEventInit) => {
      act(() => {
        on.dispatchEvent(
          new MouseEvent(type, {
            bubbles: type !== "pointerleave",
            ...init,
          }),
        );
      });
    };
  return {
    said: () => result.current,
    move: at("pointermove"),
    press: at("pointerdown"),
    leave: at("pointerleave", document),
    rest: () => {
      act(() => {
        vi.advanceTimersByTime(HANDLE_REST_MS);
      });
    },
  };
}

describe("the pane the pointer is in", () => {
  it("is the one whose card it is over, or whose corner of the gap", () => {
    const { said, move } = asking();
    expect(said().over).toBeUndefined();
    move(IN_LEFT);
    expect(said().over).toBe("left");
    move(CORNER);
    expect(said().over).toBe("left");
    move(DIVIDER);
    expect(said().over).toBeUndefined();
    move(IN_WEB);
    expect(said().over).toBe("web");
  });

  it("stays while the pointer is over the web page, which says nothing of it", () => {
    const { said, move, leave } = asking();
    move(IN_WEB);
    leave(IN_WEB);
    expect(said().over).toBe("web");
    move(DIVIDER);
    expect(said().over).toBeUndefined();
  });

  it("is none once the pointer has left the window from any other page", () => {
    const { said, move, leave } = asking();
    move(IN_LEFT);
    leave(IN_LEFT);
    expect(said().over).toBeUndefined();
  });
});

describe("the handle asked for", () => {
  it("opens once the pointer has rested in the corner, never over a card", () => {
    const { said, move, rest } = asking();
    move(IN_LEFT);
    rest();
    expect(said().near).toBeUndefined();
    move(CORNER);
    expect(said().near).toBeUndefined();
    rest();
    expect(said().near).toBe("left");
    move(DIVIDER);
    expect(said().near).toBeUndefined();
  });

  it("goes with a press in the gap, and stays away while the divider is dragged and where it is let go", () => {
    const { said, move, press, rest } = asking();
    move(CORNER);
    rest();
    press({ ...CORNER, buttons: 1 });
    expect(said().near).toBeUndefined();
    move({ ...CORNER, clientX: 254, buttons: 1 });
    rest();
    expect(said().near).toBeUndefined();
    // Let go, still in the corner.
    move({ ...CORNER, buttons: 0 });
    rest();
    expect(said().near).toBeUndefined();
    // Out of the corner and back: asked for again.
    move(IN_LEFT);
    move(CORNER);
    rest();
    expect(said().near).toBe("left");
  });

  it("is asked for again after the pointer went over a web page from the press", () => {
    const { said, move, press, leave, rest } = asking();
    move(CORNER);
    press({ ...CORNER, buttons: 1 });
    leave({ ...IN_WEB, buttons: 0 });
    move(CORNER);
    rest();
    expect(said().near).toBe("left");
  });
});
