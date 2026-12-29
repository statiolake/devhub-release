// @vitest-environment jsdom

/**
 * A region of the window's document: laid at the layout's rectangle, and
 * the Agent panes' zoom applied inside it (`ShellDocument.tsx`, `Region`).
 *
 * The zoom is CSS `zoom`, which scales an element's own lengths too, so it is
 * on an element inside the region, never on the region: the region stays at
 * the layout's rectangle. And it is there at 100 % as well, so a zoom changing
 * restyles what the region holds rather than making it again — a terminal or
 * a conversation made again is one attached again, its scroll lost.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import { aWorkspaceId, aPageId, aBrowserTabId } from "../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { PlacedChild } from "../../model/windowLayout";
import {
  browserPageFocused,
  resetKeyboardForTests,
  setBrowserPages,
} from "./keyboard";
import { Region } from "./Region";
import { shellBridgeOf } from "../bridge.testKit.js";

window.devhub = shellBridgeOf({ raiseFailure: () => undefined });

afterEach(cleanup);

const AGENTS: PlacedChild = {
  identity: { kind: "agents" },
  rect: { x: 248, y: 38, width: 900, height: 700 },
  visible: true,
};

let mounts = 0;
function Held() {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <p>held</p>;
}

function regionOf(container: HTMLElement): HTMLElement {
  const region = container.querySelector<HTMLElement>(".region");
  if (region === null) throw new Error("no region");
  return region;
}

describe("a region", () => {
  it("of a browser's pane takes the document's focus for whichever tab's page the pane shows", () => {
    const pane = (page: BrowserTabId): PlacedChild => ({
      ...AGENTS,
      identity: {
        kind: "page",
        workspaceId: aWorkspaceId("w1"),
        of: "browser",
        page,
        pane: aPageId("p1"),
      },
    });
    setBrowserPages(({ workspaceId, tab }) => ({
      key: `${workspaceId}/${String(tab)}`,
      shown: () => true,
      focus: () => undefined,
    }));
    const drawn = (page: BrowserTabId) => (
      <>
        <input />
        <Region child={pane(page)}>
          <Held />
        </Region>
      </>
    );
    try {
      const { rerender, container } = render(drawn(aBrowserTabId(1)));
      // The pane goes to another of its tabs: the region stays.
      rerender(drawn(aBrowserTabId(2)));
      container.querySelector("input")!.focus();
      // The person presses the page: the element they were in has the focus
      // no more, so the next press that moves no keys leaves them the page's.
      browserPageFocused({
        workspaceId: aWorkspaceId("w1"),
        tab: aBrowserTabId(2),
      });
      expect(document.activeElement).toBe(regionOf(container));
    } finally {
      resetKeyboardForTests();
    }
  });

  it("is laid at the layout's rectangle, whatever the zoom", () => {
    for (const zoom of [undefined, 1, 1.25, 2]) {
      const { container, unmount } = render(
        <Region child={AGENTS} zoom={zoom}>
          <Held />
        </Region>,
      );
      const region = regionOf(container);
      expect(region.style.left).toBe("248px");
      expect(region.style.top).toBe("38px");
      expect(region.style.width).toBe("900px");
      expect(region.style.height).toBe("700px");
      expect(region.style.getPropertyValue("--pane-zoom")).toBe("");
      unmount();
    }
  });

  it("zooms what it holds, inside it", () => {
    const { container } = render(
      <Region child={AGENTS} zoom={1.25}>
        <Held />
      </Region>,
    );
    const zoomed =
      regionOf(container).querySelector<HTMLElement>(".region-zoomed");
    expect(zoomed).not.toBeNull();
    expect(zoomed?.style.getPropertyValue("--pane-zoom")).toBe("1.25");
    // The zoom itself is the stylesheet's (jsdom has no CSS `zoom`).
    expect(readFileSync("src/shell/window/document.css", "utf8")).toMatch(
      /\.region-zoomed \{[^}]*\bzoom: var\(--pane-zoom\);/u,
    );
    expect(zoomed).toContainHTML("<p>held</p>");
  });

  it("keeps what it holds when the zoom changes, to and from 100 %", () => {
    mounts = 0;
    const { rerender, container } = render(
      <Region child={AGENTS} zoom={1}>
        <Held />
      </Region>,
    );
    for (const zoom of [1.25, 1, 1.5, 1]) {
      rerender(
        <Region child={AGENTS} zoom={zoom}>
          <Held />
        </Region>,
      );
      expect(
        regionOf(container)
          .querySelector<HTMLElement>(".region-zoomed")
          ?.style.getPropertyValue("--pane-zoom"),
      ).toBe(String(zoom));
    }
    expect(mounts).toBe(1);
  });
});
