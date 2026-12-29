// @vitest-environment jsdom

/** Where the find bar is while the match it goes to is, or is not, under it. */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FindHears } from "./engine";
import { FindBar } from "./FindBar";
import { drawnAt } from "../cssZoom.testKit";
import { quietBridge } from "../bridge.testKit";

/** The page, and the bar in it: at its top right, 50 high. */
let PAGE = new DOMRect(100, 40, 600, 400);
const BAR = { left: 300, top: 10, width: 290, height: 50 };

let hears: FindHears;

beforeEach(() => {
  // The keys its buttons name are read from the window's bridge.
  window.devhub = quietBridge();
  const page = document.createElement("div");
  page.getBoundingClientRect = () => PAGE;
  const box = <
    Name extends
      | "offsetParent"
      | "offsetLeft"
      | "offsetTop"
      | "offsetWidth"
      | "offsetHeight",
  >(
    name: Name,
    value: HTMLElement[Name],
  ) => {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get: () => value,
    });
  };
  box("offsetParent", page);
  box("offsetLeft", BAR.left);
  box("offsetTop", BAR.top);
  box("offsetWidth", BAR.width);
  box("offsetHeight", BAR.height);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(): (at: DOMRect) => string {
  render(
    <FindBar
      start={(given) => {
        hears = given;
        return {
          setQuery: () => undefined,
          step: () => undefined,
          status: () => ({ total: 1, current: 0, complete: true }),
          dispose: () => undefined,
        };
      }}
      scope={{ key: "one", name: "検索中" }}
      onClose={() => undefined}
    />,
  );
  return (at) => {
    act(() => {
      hears.shown(at);
    });
    return screen.getByRole("search").style.translate;
  };
}

it("goes just beneath a match that would be under it, and back for the next one elsewhere", () => {
  const at = open();
  // Under the bar's top right: beneath it, 20 down.
  expect(at(new DOMRect(500, 55, 30, 15))).toBe("0 20px");
  // Where the bar belongs is what counts, not where it is now.
  expect(at(new DOMRect(500, 90, 30, 5))).toBe("0 45px");
  // Beside it, and under it: the bar's own place again.
  expect(at(new DOMRect(120, 55, 30, 15))).toBe("0 0px");
  expect(at(new DOMRect(500, 55, 30, 15))).toBe("0 20px");
  expect(at(new DOMRect(500, 200, 30, 15))).toBe("0 0px");
});

it("goes as far down on a page drawn larger, in the page's own pixels", () => {
  const undo = drawnAt(2);
  try {
    PAGE = new DOMRect(200, 80, 1200, 800);
    const at = open();
    expect(at(new DOMRect(1000, 110, 60, 30))).toBe("0 20px");
    expect(at(new DOMRect(1000, 400, 60, 30))).toBe("0 0px");
  } finally {
    undo();
    PAGE = new DOMRect(100, 40, 600, 400);
  }
});

it("stays in its place on a page with no room beneath the match", () => {
  const at = open();
  expect(at(new DOMRect(350, 55, 300, 370))).toBe("0 0px");
});
