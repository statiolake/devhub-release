// @vitest-environment jsdom

/**
 * What a page's overlay draws and says (`PageOverlayApp.tsx`): the guard
 * over a page an Agent operates, naming who; the person's moves and the
 * take-over said to main; the cursor's arrival said once it is drawn.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  PageOverlayAct,
  PageOverlayApi,
  PageOverlayWire,
} from "../ipc/pageOverlay";
import { PageOverlayApp } from "./PageOverlayApp";
import { pinMark } from "../model/pinMark";
import type { ShellPageBridge } from "../ipc/contract";

beforeAll(() => {
  Object.assign(window, {
    devhub: {
      raiseFailure: () => undefined,
      onTheme: () => () => undefined,
    } satisfies Partial<ShellPageBridge>,
  });
});
afterEach(cleanup);

function client() {
  let say: ((wire: PageOverlayWire) => void) | undefined;
  const acts: PageOverlayAct[] = [];
  const api: PageOverlayApi = {
    onOverlay: (listener) => {
      say = listener;
      return () => {
        say = undefined;
      };
    },
    act: vi.fn((one: PageOverlayAct) => {
      acts.push(one);
      return Promise.resolve();
    }),
  };
  return {
    api,
    acts,
    draw: (wire: PageOverlayWire) => {
      act(() => say?.(wire));
    },
  };
}

/**
 * A pointer move at a place. jsdom's `PointerEvent` drops the coordinates, so
 * it is a `MouseEvent` named `pointermove`: the name is what React listens
 * for, the coordinates what the guard measures.
 */
function move(element: Element, x: number, y: number) {
  fireEvent(
    element,
    new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }),
  );
}

describe("a page's overlay", () => {
  it("says it listens, then draws the guard naming who operates the page", () => {
    const one = client();
    const { container } = render(<PageOverlayApp client={one.api} />);
    expect(one.acts).toEqual([{ kind: "listening" }]);
    expect(container.querySelector(".browser-guard")).toBeNull();
    one.draw({ over: { kind: "guard", actor: "claude 1" }, pins: [] });
    expect(container.querySelector(".browser-guard")).not.toBeNull();
    expect(screen.getByText(/claude 1/u)).toBeInTheDocument();
  });

  it("says the take-over, and the person's move once it went from where it rested", () => {
    const one = client();
    const { container } = render(<PageOverlayApp client={one.api} />);
    one.draw({ over: { kind: "guard", actor: "claude 1" }, pins: [] });
    const guard = container.querySelector(".browser-guard")!;
    move(guard, 100, 100);
    move(guard, 101, 101);
    expect(one.acts.filter((a) => a.kind === "person-moved")).toHaveLength(0);
    move(guard, 120, 100);
    expect(one.acts.filter((a) => a.kind === "person-moved")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /引き継ぐ/u }));
    expect(one.acts.at(-1)).toEqual({ kind: "take-over" });
  });

  it("draws the cursor and the pins it is told of", () => {
    const one = client();
    const { container } = render(<PageOverlayApp client={one.api} />);
    one.draw({
      over: { kind: "guard", actor: "claude 1" },
      cursor: {
        state: {
          shown: true,
          cursor: { x: 40, y: 50 },
          presses: 0,
          typing: false,
          looks: 0,
        },
        glideMs: 0,
        glide: 0,
      },
      pins: [{ n: 1, rect: { x: 10, y: 20, width: 30, height: 40 } }],
    });
    expect(container.querySelector(".browser-agent-cursor")).not.toBeNull();
    expect(container.querySelector(".browser-pin-mark")).toHaveTextContent("1");
  });

  it("over a page no Agent operates, draws only its pin's mark, where its box is", () => {
    const one = client();
    const { container } = render(<PageOverlayApp client={one.api} />);
    const pin = { n: 3, rect: { x: 200, y: 150, width: 80, height: 30 } };
    const mark = pinMark(pin);
    one.draw({
      over: { kind: "mark", at: { x: mark.x - 2, y: mark.y - 2 } },
      pins: [pin],
    });
    expect(container.querySelector(".browser-guard")).toBeNull();
    expect(container.querySelector(".browser-pin-outline")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    const drawn = container.querySelector<HTMLElement>(".browser-pin-mark")!;
    expect(drawn).toHaveTextContent("3");
    expect(drawn.style.left).toBe(`${String(mark.x)}px`);
    expect(drawn.style.width).toBe(`${String(mark.width)}px`);
    // The drawing is moved so the mark is in its box, at the box's corner.
    const layer = container.querySelector<HTMLElement>(".browser-overlay")!;
    expect(layer.style.transform).toBe(
      `translate(${String(2 - mark.x)}px, ${String(2 - mark.y)}px)`,
    );
    // Moved, not cut to its own box: the view's rectangle cuts it.
    expect(layer.style.overflow).toBe("visible");
  });
});
