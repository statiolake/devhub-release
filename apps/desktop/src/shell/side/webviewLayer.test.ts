// @vitest-environment jsdom

/**
 * The browsers' layer's own rules (`webviewLayer.ts`): a webview is made
 * once and removed once, never moved in the document (a); a page not seen
 * is laid out and never `display: none` (b); and a guest is reported to main
 * once its element can say its id.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserGuestsWire } from "../../ipc/contract";
import { WebviewLayer } from "./webviewLayer";

beforeAll(() => {
  // jsdom has none; the layer only needs to be told to lay out again.
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});

function harness() {
  let listener: ((wire: BrowserGuestsWire) => void) | undefined;
  const attached = vi.fn(() => Promise.resolve());
  const raiseFailure = vi.fn();
  const closed = vi.fn(() => Promise.resolve());
  const root = document.createElement("div");
  root.id = "webviews";
  document.body.append(root);
  const layer = new WebviewLayer(root, {
    bridge: {
      browserGuestAttached: attached,
      browserPageClosed: closed,
      raiseFailure,
      onBrowserGuests: (one) => {
        listener = one;
        return () => {
          listener = undefined;
        };
      },
    },
  });
  const tell = (wire: BrowserGuestsWire) => {
    listener!(wire);
  };
  return { root, layer, tell, attached, raiseFailure, closed };
}

/** Every change to the layer's children, as a list of what was added and removed. */
function watchChildren(root: HTMLElement) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((list) => records.push(...list));
  observer.observe(root, { childList: true });
  return () => {
    records.push(...observer.takeRecords());
    observer.disconnect();
    return records.flatMap((one) => [
      ...[...one.addedNodes].map((node) => [
        "added",
        (node as HTMLElement).dataset["tab"],
      ]),
      ...[...one.removedNodes].map((node) => [
        "removed",
        (node as HTMLElement).dataset["tab"],
      ]),
    ]);
  };
}

function slotAt(x: number, y: number, width: number, height: number) {
  const slot = document.createElement("div");
  slot.getBoundingClientRect = () =>
    ({
      left: x,
      top: y,
      width,
      height,
      x,
      y,
      right: x + width,
      bottom: y + height,
    }) as DOMRect;
  document.body.append(slot);
  return slot;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the browsers' layer", () => {
  it("makes a webview once per tab, in its partition, with the one page main allows", () => {
    const { root, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "persist:devhub-browser-1", zoom: 1 },
        { tab: 2, partition: "devhub-incognito-3", zoom: 1 },
      ],
      shown: 1,
    });
    const views = [...root.querySelectorAll("webview")];
    expect(
      views.map((one) => [
        one.getAttribute("partition"),
        one.getAttribute("src"),
      ]),
    ).toEqual([
      ["persist:devhub-browser-1", "about:blank"],
      ["devhub-incognito-3", "about:blank"],
    ]);
  });

  it("never moves a webview: the tab in front changing, a slot coming and going, a tab added and one closed", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "p1", zoom: 1 },
        { tab: 2, partition: "p1", zoom: 1 },
      ],
      shown: 1,
    });
    const first = root.querySelector('webview[data-tab="1"]');
    const changes = watchChildren(root);
    const slot = slotAt(10, 20, 300, 200);
    layer.slot("w1", slot);
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "p1", zoom: 1 },
        { tab: 2, partition: "p1", zoom: 1 },
      ],
      shown: 2,
    });
    layer.slot("w1", undefined);
    layer.slot("w1", slot);
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 2, partition: "p1", zoom: 1 },
        { tab: 3, partition: "p1", zoom: 1 },
      ],
      shown: 3,
    });
    // Only the closed tab's element left, and only the new one came.
    expect(changes()).toEqual([
      ["removed", "1"],
      ["added", "3"],
    ]);
    expect(first?.isConnected).toBe(false);
  });

  it("shows the tab main says over its slot, and lays every other out there, unseen and never display: none", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "p1", zoom: 1 },
        { tab: 2, partition: "p1", zoom: 1 },
      ],
      shown: 2,
    });
    // No slot yet: laid out, unseen.
    const views = () =>
      [...root.querySelectorAll<HTMLElement>("webview")].map((one) => ({
        tab: one.dataset["tab"],
        seen: !one.hasAttribute("data-hidden"),
        rect: [
          one.style.left,
          one.style.top,
          one.style.width,
          one.style.height,
        ],
        display: one.style.display,
      }));
    expect(
      views().every(
        (one) => !one.seen && one.rect[2] !== "" && one.display === "",
      ),
    ).toBe(true);
    layer.slot("w1", slotAt(10, 20, 300, 200));
    expect(views()).toEqual([
      {
        tab: "1",
        seen: false,
        rect: ["10px", "20px", "300px", "200px"],
        display: "",
      },
      {
        tab: "2",
        seen: true,
        rect: ["10px", "20px", "300px", "200px"],
        display: "",
      },
    ]);
    expect(layer.page("w1")?.dataset["tab"]).toBe("2");
    // The slot went (another of the area's tabs in front): every page stays
    // where it was, unseen.
    layer.slot("w1", undefined);
    expect(views().map((one) => [one.seen, one.rect])).toEqual([
      [false, ["10px", "20px", "300px", "200px"]],
      [false, ["10px", "20px", "300px", "200px"]],
    ]);
  });

  /**
   * A page's zoom is its element's CSS `zoom`, which zooms the element's own
   * lengths too: its rectangle is given in the zoom's pixels, so it covers
   * its slot exactly. It is the element's before the element is in the
   * document, so the guest's first frame is drawn at it, and a later zoom
   * moves the same element, never a new one. (jsdom drops the `zoom`
   * declaration itself, so its lengths say it here; the Electron suite
   * reads the page's own device pixel ratio.)
   */
  it("draws a page at its zoom over its slot, from before it is in the document", () => {
    const { root, layer, tell } = harness();
    // The size the element had as it went in, read in that moment: the
    // unslotted page's 1280×800, in the zoom's pixels.
    const sizes: string[] = [];
    const append = root.append.bind(root);
    root.append = (...nodes: (Node | string)[]) => {
      for (const node of nodes) {
        const style = (node as HTMLElement).style;
        sizes.push(`${style.width}×${style.height}`);
      }
      append(...nodes);
    };
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1.25 }],
      shown: 1,
    });
    expect(sizes).toEqual(["1024px×640px"]);
    layer.slot("w1", slotAt(100, 50, 500, 400));
    const view = () => root.querySelector<HTMLElement>("webview")!;
    const laid = () => [
      view().style.left,
      view().style.top,
      view().style.width,
      view().style.height,
    ];
    expect(laid()).toEqual(["80px", "40px", "400px", "320px"]);
    const before = view();
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 0.5 }],
      shown: 1,
    });
    expect(view()).toBe(before);
    expect(laid()).toEqual(["200px", "100px", "1000px", "800px"]);
  });

  it("hides the page of a slot in a hidden region", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1 }],
      shown: 1,
    });
    const region = document.createElement("div");
    region.className = "region";
    region.setAttribute("data-hidden", "");
    const slot = slotAt(0, 0, 100, 100);
    region.append(slot);
    document.body.append(region);
    layer.slot("w1", slot);
    expect(root.querySelector("webview")?.hasAttribute("data-hidden")).toBe(
      true,
    );
    region.removeAttribute("data-hidden");
    layer.place();
    expect(root.querySelector("webview")?.hasAttribute("data-hidden")).toBe(
      false,
    );
  });

  it("reports the guest once its element can say its id, a few turns after it attached", async () => {
    vi.useFakeTimers();
    try {
      const { root, tell, attached } = harness();
      tell({
        workspaceId: "w1",
        guests: [{ tab: 4, partition: "p1", zoom: 1 }],
      });
      const view = root.querySelector("webview") as HTMLElement & {
        getWebContentsId?: () => number;
      };
      let asked = 0;
      view.getWebContentsId = () => {
        asked += 1;
        if (asked < 3) throw new Error("not yet");
        return 77;
      };
      view.dispatchEvent(new Event("did-attach"));
      expect(attached).not.toHaveBeenCalled();
      await vi.runAllTimersAsync();
      expect(attached.mock.calls).toEqual([
        [{ workspaceId: "w1", tab: 4, webContentsId: 77 }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells main of a page that closed itself, by its Workspace and tab", () => {
    const { root, tell, closed } = harness();
    tell({ workspaceId: "w2", guests: [{ tab: 9, partition: "p", zoom: 1 }] });
    root.querySelector("webview")!.dispatchEvent(new Event("close"));
    expect(closed.mock.calls).toEqual([[{ workspaceId: "w2", tab: 9 }]]);
  });
});
