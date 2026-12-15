// @vitest-environment jsdom

/**
 * The browsers' layer's own rules (`webviewLayer.ts`): a webview is made
 * once and removed once, never moved in the document (a); a page not seen
 * is laid out and never `display: none` (b); and a guest is reported to main
 * once its element can say its id.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BrowserGuestsWire } from "../../ipc/contract";
import { HAND_OVER_MS, WebviewLayer } from "./webviewLayer";

beforeAll(() => {
  // jsdom has none; the layer only needs to be told to lay out again.
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});

function harness(ground = { x: 0, y: 0, width: 2000, height: 1200 }) {
  const window = { ground };
  let listener: ((wire: BrowserGuestsWire) => void) | undefined;
  const attached = vi.fn(() => Promise.resolve());
  const raiseFailure = vi.fn();
  const closed = vi.fn(() => Promise.resolve());
  const shown = vi.fn();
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
    shown,
    ground: () => window.ground,
  });
  const tell = (wire: BrowserGuestsWire) => {
    listener!(wire);
  };
  return { root, layer, tell, attached, raiseFailure, closed, shown, window };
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

  it("never moves a webview: a slot coming and going, moving to another pane, a tab added and one closed", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "p1", zoom: 1 },
        { tab: 2, partition: "p1", zoom: 1 },
      ],
    });
    const first = root.querySelector('webview[data-tab="1"]');
    const changes = watchChildren(root);
    const slot = slotAt(10, 20, 300, 200);
    layer.slot("w1", 1, slot);
    layer.slot("w1", 2, slotAt(320, 20, 300, 200));
    layer.slot("w1", 1, undefined);
    layer.slot("w1", 1, slotAt(10, 240, 300, 200));
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 2, partition: "p1", zoom: 1 },
        { tab: 3, partition: "p1", zoom: 1 },
      ],
    });
    // Only the closed tab's element left, and only the new one came.
    expect(changes()).toEqual([
      ["removed", "1"],
      ["added", "3"],
    ]);
    expect(first?.isConnected).toBe(false);
  });

  it("shows each tab over its own pane's slot, and lays one with no slot out where its browser was last seen, unseen and never display: none", () => {
    vi.useFakeTimers();
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [
        { tab: 1, partition: "p1", zoom: 1 },
        { tab: 2, partition: "p1", zoom: 1 },
      ],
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
    layer.slot("w1", 2, slotAt(10, 20, 300, 200));
    expect(views()).toEqual([
      {
        // Never seen: at the size it would be seen at in that pane.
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
    expect(layer.page("w1", 2)?.dataset["tab"]).toBe("2");
    expect(layer.page("w1", 1)?.dataset["tab"]).toBe("1");
    layer.slot("w1", 1, slotAt(320, 20, 300, 200));
    expect(views().map((one) => [one.seen, one.rect])).toEqual([
      [true, ["320px", "20px", "300px", "200px"]],
      [true, ["10px", "20px", "300px", "200px"]],
    ]);
    // A pane went, and no page came over its place: its page stays where
    // it was until nothing has come for it, and is then unseen under the
    // pane its browser still has.
    layer.slot("w1", 2, undefined);
    expect(views()[1]).toMatchObject({
      seen: true,
      rect: ["10px", "20px", "300px", "200px"],
    });
    vi.advanceTimersByTime(HAND_OVER_MS);
    expect(views().map((one) => [one.seen, one.rect])).toEqual([
      [true, ["320px", "20px", "300px", "200px"]],
      [false, ["320px", "20px", "300px", "200px"]],
    ]);
    vi.useRealTimers();
  });

  it("a pane going to another of its tabs: the page on screen stays, taking no input, until the one that comes is on it, sized already (#219)", () => {
    vi.useFakeTimers();
    try {
      const { root, layer, tell, shown } = harness();
      tell({
        workspaceId: "w1",
        guests: [
          { tab: 1, partition: "p1", zoom: 1 },
          { tab: 2, partition: "p1", zoom: 1 },
        ],
      });
      const view = (tab: number) =>
        root.querySelector<HTMLElement>(`webview[data-tab="${String(tab)}"]`)!;
      const seen = (tab: number) => !view(tab).hasAttribute("data-hidden");
      layer.slot("w1", 1, slotAt(10, 20, 300, 200));
      expect(shown.mock.calls).toEqual([["w1", 1]]);
      // The page that is to come is laid out at the pane's size already.
      expect([view(2).style.width, view(2).style.height]).toEqual([
        "300px",
        "200px",
      ]);
      // Every showing and hiding, in order, as it is done.
      const order: string[] = [];
      for (const tab of [1, 2]) {
        const element = view(tab);
        const hide = element.setAttribute.bind(element);
        const show = element.removeAttribute.bind(element);
        element.setAttribute = (name, value) => {
          if (name === "data-hidden") order.push(`${String(tab)} hidden`);
          hide(name, value);
        };
        element.removeAttribute = (name) => {
          if (name === "data-hidden") order.push(`${String(tab)} shown`);
          show(name);
        };
      }
      // The old tab's slot goes first, the new one's comes a moment later.
      layer.slot("w1", 1, undefined);
      expect([seen(1), seen(2)]).toEqual([true, false]);
      expect(view(1).style.pointerEvents).toBe("none");
      vi.advanceTimersByTime(HAND_OVER_MS / 2);
      expect(seen(1)).toBe(true);
      layer.slot("w1", 2, slotAt(10, 20, 300, 200));
      expect([seen(1), seen(2)]).toEqual([false, true]);
      expect(view(1).style.pointerEvents).toBe("");
      expect(order).toEqual(["2 shown", "1 hidden"]);
      expect(shown.mock.calls).toEqual([
        ["w1", 1],
        ["w1", 2],
      ]);
      // Nothing more happens once the wait would have ended.
      vi.advanceTimersByTime(HAND_OVER_MS);
      expect([seen(1), seen(2)]).toEqual([false, true]);
      // Back again, the other way: the same.
      layer.slot("w1", 2, undefined);
      layer.slot("w1", 1, slotAt(10, 20, 300, 200));
      expect([seen(1), seen(2)]).toEqual([true, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an unseen page under the ground of now, never where a layout that was had its pane (#243)", () => {
    vi.useFakeTimers();
    try {
      // The content area: under the title bar, over the status bar's band.
      const { root, layer, tell, window } = harness({
        x: 200,
        y: 40,
        width: 1000,
        height: 700,
      });
      const inGround = () =>
        [...root.querySelectorAll<HTMLElement>("webview")].map((one) => {
          const [x, y, width, height] = [
            one.style.left,
            one.style.top,
            one.style.width,
            one.style.height,
          ].map((length) => Number.parseFloat(length)) as [
            number,
            number,
            number,
            number,
          ];
          const g = window.ground;
          return (
            !one.hasAttribute("data-hidden") ||
            (x >= g.x &&
              y >= g.y &&
              x + width <= g.x + g.width &&
              y + height <= g.y + g.height)
          );
        });
      const view = (tab: number) =>
        root.querySelector<HTMLElement>(`webview[data-tab="${String(tab)}"]`)!;
      const rect = (tab: number) =>
        [
          view(tab).style.left,
          view(tab).style.top,
          view(tab).style.width,
          view(tab).style.height,
        ].join(" ");
      tell({
        workspaceId: "w1",
        guests: [
          { tab: 1, partition: "p1", zoom: 1 },
          { tab: 2, partition: "p1", zoom: 1 },
        ],
      });
      // Never seen, and no pane yet: at the ground's corner, cut to it (the
      // usual size is larger than this window's ground).
      expect(rect(1)).toBe("200px 40px 1000px 700px");
      expect(inGround()).toEqual([true, true]);
      // Seen in a pane that reaches the ground's lower edge.
      const slot = slotAt(700, 140, 500, 600);
      layer.slot("w1", 1, slot);
      expect([rect(1), rect(2)]).toEqual([
        "700px 140px 500px 600px",
        "700px 140px 500px 600px",
      ]);
      // Its pane went (its Workspace left the front), and then the window
      // grew smaller: where the page was is the status bar's band now.
      layer.slot("w1", 1, undefined);
      vi.advanceTimersByTime(HAND_OVER_MS);
      expect(rect(1)).toBe("700px 140px 500px 600px");
      window.ground = { x: 200, y: 40, width: 800, height: 400 };
      layer.place();
      expect(inGround()).toEqual([true, true]);
      expect([rect(1), rect(2)]).toEqual([
        "200px 40px 500px 400px",
        "200px 40px 500px 400px",
      ]);
      // Seen again in the smaller layout: over its slot as it is now, and
      // the tab behind it with it.
      layer.slot("w1", 1, slotAt(600, 140, 400, 300));
      expect([rect(1), rect(2)]).toEqual([
        "600px 140px 400px 300px",
        "600px 140px 400px 300px",
      ]);
      expect(inGround()).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a page that waits for its replacement at once when the layout moves (#243)", () => {
    vi.useFakeTimers();
    try {
      const { root, layer, tell, window } = harness();
      tell({
        workspaceId: "w1",
        guests: [
          { tab: 1, partition: "p1", zoom: 1 },
          { tab: 2, partition: "p1", zoom: 1 },
        ],
      });
      const view = (tab: number) =>
        root.querySelector<HTMLElement>(`webview[data-tab="${String(tab)}"]`)!;
      const seen = (tab: number) => !view(tab).hasAttribute("data-hidden");
      // Two panes; the first goes to no tab, and its page waits.
      let other = { x: 600, y: 20, width: 300, height: 200 };
      const second = slotAt(0, 0, 0, 0);
      second.getBoundingClientRect = () =>
        ({ left: other.x, top: other.y, ...other }) as DOMRect;
      layer.slot("w1", 1, slotAt(10, 20, 300, 200));
      layer.slot("w1", 2, second);
      layer.slot("w1", 1, undefined);
      expect([seen(1), seen(2)]).toEqual([true, true]);
      // The other pane's rectangle changes (a divider): the layout the
      // waiting page stood in is no more.
      other = { x: 500, y: 20, width: 400, height: 200 };
      layer.place();
      expect([seen(1), seen(2)]).toEqual([false, true]);
      expect(view(1).style.pointerEvents).toBe("");
      // And the same when the ground changes (the window's size).
      layer.slot("w1", 1, slotAt(10, 20, 300, 200));
      layer.slot("w1", 1, undefined);
      expect(seen(1)).toBe(true);
      window.ground = { x: 0, y: 0, width: 1900, height: 1100 };
      layer.place();
      expect(seen(1)).toBe(false);
      // Nothing is left to happen when the wait would have ended.
      vi.advanceTimersByTime(HAND_OVER_MS);
      expect([seen(1), seen(2)]).toEqual([false, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not show a page its pane draws a problem over", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1 }],
    });
    layer.slot("w1", 1, slotAt(10, 20, 300, 200));
    const seen = () =>
      !root.querySelector("webview")!.hasAttribute("data-hidden");
    expect(seen()).toBe(true);
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1, problem: true }],
    });
    expect(seen()).toBe(false);
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1 }],
    });
    expect(seen()).toBe(true);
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
    });
    expect(sizes).toEqual(["1024px×640px"]);
    layer.slot("w1", 1, slotAt(100, 50, 500, 400));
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
    });
    expect(view()).toBe(before);
    expect(laid()).toEqual(["200px", "100px", "1000px", "800px"]);
  });

  it("hides the page of a slot in a hidden region", () => {
    const { root, layer, tell } = harness();
    tell({
      workspaceId: "w1",
      guests: [{ tab: 1, partition: "p1", zoom: 1 }],
    });
    const region = document.createElement("div");
    region.className = "region";
    region.setAttribute("data-hidden", "");
    const slot = slotAt(0, 0, 100, 100);
    region.append(slot);
    document.body.append(region);
    layer.slot("w1", 1, slot);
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
