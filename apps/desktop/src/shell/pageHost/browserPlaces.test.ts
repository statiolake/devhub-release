// @vitest-environment jsdom

/**
 * Where the browsers' pages are seen (`browserPlaces.ts`, rule b): a page
 * covered by anything that floats is never drawn live. It is said
 * `covered` at once, and its place is a plain surface until its own still,
 * taken for that place, is drawn in it; each page side by side has its own.
 */

import { HandFrames } from "../frames.testKit";
import { nextMoment } from "../../model/waiting.testKit";
import type { BrowserTabId } from "../../model/browserTabId";
import { aWorkspaceId, aBrowserTabId } from "../../model/ids.testKit";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ShellBridge } from "../../ipc/contract";
import type { BrowserPlacesWire, BrowserStillWire } from "../../ipc/browser";
import type { LayoutRect } from "../../model/geometry";
import { BrowserPlaces, STILL_LINGER_MS } from "./browserPlaces";
import { fakeOf } from "../../model/fake.testKit";

const LEFT: LayoutRect = { x: 0, y: 40, width: 400, height: 300 };
const RIGHT: LayoutRect = { x: 410, y: 40, width: 400, height: 300 };

let frames: HandFrames;

beforeAll(() => {
  frames = new HandFrames();
});

beforeEach(() => {
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function slotAt(rect: LayoutRect): HTMLElement {
  const element = document.createElement("div");
  element.getBoundingClientRect = () =>
    ({
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
    }) as DOMRect;
  document.body.append(element);
  return element;
}

function setUp() {
  const layer = document.createElement("div");
  document.body.append(layer);
  const said: BrowserPlacesWire[] = [];
  let hearStill: ((still: BrowserStillWire) => void) | undefined;
  let floating = false;
  const bridge = fakeOf<
    Pick<
      ShellBridge,
      | "browserPlaces"
      | "onBrowserStill"
      | "focusBrowserPage"
      | "onBrowserTargetUrl"
    >
  >("ShellBridge", {
    browserPlaces: (wire: BrowserPlacesWire) => {
      said.push(wire);
    },
    onBrowserStill: (listener: (still: BrowserStillWire) => void) => {
      hearStill = listener;
      return () => undefined;
    },
    focusBrowserPage: () => undefined,
    onBrowserTargetUrl: () => () => undefined,
  });
  const shown: number[] = [];
  const places = new BrowserPlaces(layer, {
    bridge,
    shown: (_workspaceId, tab) => shown.push(tab),
    floating: () => floating,
  });
  return {
    layer,
    places,
    said,
    shown,
    float(now: boolean) {
      floating = now;
      places.place();
      frames.run();
    },
    still(
      tab: BrowserTabId,
      rect: LayoutRect,
      url = `data:still-${String(tab)}`,
    ) {
      hearStill?.({ workspaceId: aWorkspaceId("w"), tab, rect, url });
    },
    covers: () => [...layer.querySelectorAll<HTMLElement>(".browser-still")],
    last: () => said.at(-1)?.pages ?? [],
  };
}

describe("a page's place", () => {
  it("has the corners of the card it is in", () => {
    const one = setUp();
    const card = document.createElement("div");
    card.className = "region";
    // jsdom reads no corner out of the `border-radius` they are written as.
    card.style.borderBottomRightRadius = "10px";
    document.body.append(card);
    const slot = slotAt(LEFT);
    card.append(slot);
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slot);
    frames.run();
    expect(one.last()[0]?.radius).toBe(10);
  });
});

describe("a page that has not come yet", () => {
  it("is given its place, and takes the keys only as it comes", async () => {
    const one = setUp();
    const slot = slotAt(LEFT);
    slot.setAttribute("data-awaited", "");
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slot);
    frames.run();
    expect(one.last()[0]?.show).toBe("live");
    expect([
      one.places.page(aWorkspaceId("w"), aBrowserTabId(1)).shown(),
      one.shown,
    ]).toEqual([false, []]);
    slot.removeAttribute("data-awaited");
    // The document's change is heard, and the pages laid at the next frame.
    await nextMoment();
    frames.run();
    expect([
      one.places.page(aWorkspaceId("w"), aBrowserTabId(1)).shown(),
      one.shown,
    ]).toEqual([true, [1]]);
  });
});

describe("a covered page", () => {
  it("is said covered at once, and its place is a plain surface before its still comes", () => {
    const one = setUp();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slotAt(LEFT));
    frames.run();
    expect(one.last()).toEqual([
      { workspaceId: "w", tab: 1, rect: LEFT, radius: 0, show: "live" },
    ]);
    one.float(true);
    expect(one.last()).toEqual([
      { workspaceId: "w", tab: 1, rect: LEFT, radius: 0, show: "covered" },
    ]);
    const [cover] = one.covers();
    expect(cover).toBeDefined();
    expect(cover?.style.left).toBe("0px");
    expect(cover?.style.width).toBe("400px");
    expect(cover?.querySelector("img")).toBeNull();
  });

  it("draws its still in its place, for the place it was taken for only", async () => {
    const one = setUp();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slotAt(LEFT));
    one.float(true);
    one.still(aBrowserTabId(1), RIGHT);
    await nextMoment();
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
    one.still(aBrowserTabId(1), LEFT);
    await nextMoment();
    expect(one.covers()[0]?.querySelector("img")?.src).toBe("data:still-1");
  });

  it("begins its next cover with its last still, until its own comes, at that size only", async () => {
    const gone = () =>
      vi.waitFor(() => {
        expect(one.covers()).toHaveLength(0);
      });
    const one = setUp();
    const slot = slotAt(LEFT);
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slot);
    one.float(true);
    one.still(aBrowserTabId(1), LEFT, "data:before");
    await nextMoment();
    one.float(false);
    await gone();
    one.float(true);
    const shown = () => one.covers()[0]?.querySelector("img")?.src;
    expect(shown()).toBe("data:before");
    one.still(aBrowserTabId(1), LEFT, "data:now");
    await nextMoment();
    expect(shown()).toBe("data:now");
    expect(one.covers()[0]?.querySelectorAll("img")).toHaveLength(1);
    one.float(false);
    await gone();
    slot.getBoundingClientRect = () =>
      new DOMRect(LEFT.x, LEFT.y, LEFT.width / 2, LEFT.height);
    one.float(true);
    expect(shown()).toBeUndefined();
  });

  it("has its own cover and still side by side", async () => {
    const one = setUp();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slotAt(LEFT));
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(2), slotAt(RIGHT));
    one.float(true);
    expect(one.last().map((page) => page.show)).toEqual(["covered", "covered"]);
    expect(one.covers()).toHaveLength(2);
    one.still(aBrowserTabId(2), RIGHT);
    await nextMoment();
    const [left, right] = one.covers();
    expect(left?.querySelector("img")).toBeNull();
    expect(right?.querySelector("img")?.src).toBe("data:still-2");
  });

  it("is a plain surface again after it left the screen and came back covered", async () => {
    const one = setUp();
    const slot = slotAt(LEFT);
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slot);
    one.float(true);
    one.still(aBrowserTabId(1), LEFT);
    await nextMoment();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), undefined);
    frames.run();
    expect(one.last()).toEqual([]);
    expect(one.covers()).toHaveLength(0);
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slot);
    frames.run();
    expect(one.last()[0]?.show).toBe("covered");
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
  });

  it("says a still it could not draw, and stays the plain surface", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    HTMLImageElement.prototype.decode = () =>
      Promise.reject(new Error("bad picture"));
    const one = setUp();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slotAt(LEFT));
    one.float(true);
    one.still(aBrowserTabId(1), LEFT);
    await nextMoment();
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
    expect(String(said.mock.calls[0]?.[0])).toMatch(/bad picture/u);
  });

  it("is live again once nothing floats, its cover gone a moment later", () => {
    // The timers only: the frames are this file's own.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const one = setUp();
    one.places.slot(aWorkspaceId("w"), aBrowserTabId(1), slotAt(LEFT));
    one.float(true);
    one.float(false);
    expect(one.last()[0]?.show).toBe("live");
    expect(one.covers()).toHaveLength(1);
    vi.advanceTimersByTime(STILL_LINGER_MS);
    expect(one.covers()).toHaveLength(0);
  });
});
