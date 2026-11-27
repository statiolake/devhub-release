// @vitest-environment jsdom

/**
 * The right area's switch for Agents: one, at the right end of the area's
 * own tab row — there whichever of ターミナル and ブラウザ is selected, and
 * whether or not the browser has a tab open, so it can always be switched
 * on — and nowhere else (not the toolbar, not the empty browser).
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type {
  BrowserChromeWire,
  SideAction,
  SideWire,
} from "../../ipc/contract";
import { SideArea } from "./SideApp";

beforeAll(() => {
  // The toolbar listens for Cmd+L on the page's bridge, the tab row for
  // the review's count.
  (window as unknown as { devhub: unknown }).devhub = {
    onFocusAddress: () => () => undefined,
    onReview: () => () => undefined,
  };
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const browser = (agentsOn: boolean, tabs: number): BrowserChromeWire => ({
  agentsOn,
  holder: "agent",
  driving: false,
  connections: 0,
  tabs: Array.from({ length: tabs }, (_, id) => ({
    id,
    title: `Tab ${String(id)}`,
    url: "https://example.test/",
    loading: false,
    incognito: false,
  })),
  ...(tabs > 0 ? { activeTab: 0 } : {}),
  url: tabs > 0 ? "https://example.test/" : "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  downloads: [],
});

const side = (
  tab: "terminal" | "browser",
  wire: BrowserChromeWire,
): SideWire => ({ workspaceId: "w1", tab, terminal: true, browser: wire });

describe("the switch for Agents", () => {
  for (const tab of ["terminal", "browser"] as const) {
    for (const tabs of [0, 2]) {
      it(`is in the tab row, once, on ${tab} with ${String(tabs)} browser tabs`, () => {
        render(
          <SideArea
            side={side(tab, browser(false, tabs))}
            act={() => undefined}
            onChromeHeight={() => undefined}
          />,
        );
        const switches = screen.getAllByRole("switch");
        expect(switches).toHaveLength(1);
        const row = document.querySelector(".side-strip");
        expect(row).toContainElement(switches[0]!);
        // At its right end: after the area's tabs.
        expect(row?.lastElementChild).toBe(switches[0]);
        expect(switches[0]).toHaveAttribute("aria-checked", "false");
        expect(switches[0]).toHaveTextContent("Agents off");
      });
    }
  }

  it("switches on with no browser tab open, and says so when main does", () => {
    const acts: SideAction[] = [];
    const { rerender } = render(
      <SideArea
        side={side("browser", browser(false, 0))}
        act={(action) => acts.push(action)}
        onChromeHeight={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect(acts).toEqual([{ kind: "agents-on", on: true }]);
    rerender(
      <SideArea
        side={side("browser", browser(true, 0))}
        act={(action) => acts.push(action)}
        onChromeHeight={() => undefined}
      />,
    );
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("switch")).toHaveTextContent("Agents on");
  });
});
