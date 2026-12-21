// @vitest-environment jsdom

/**
 * Where the browsers' pages are seen (`browserPlaces.ts`, rule b): a page
 * covered by anything that floats is never drawn live. It is said
 * `covered` at once, and its place is a plain surface until its own still,
 * taken for that place, is drawn in it; each page side by side has its own.
 */

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  BrowserPlacesWire,
  BrowserStillWire,
  ShellBridge,
} from "../../ipc/contract";
import { BrowserPlaces, STILL_LINGER_MS, type Rect } from "./browserPlaces";

const LEFT: Rect = { x: 0, y: 40, width: 400, height: 300 };
const RIGHT: Rect = { x: 410, y: 40, width: 400, height: 300 };

/** The frames asked for and not drawn yet. */
let frames: FrameRequestCallback[] = [];

function drawFrames(): void {
  const now = frames;
  frames = [];
  for (const one of now) one(0);
}

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  globalThis.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  globalThis.cancelAnimationFrame = () => undefined;
});

beforeEach(() => {
  frames = [];
  HTMLImageElement.prototype.decode = () => Promise.resolve();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function slotAt(rect: Rect): HTMLElement {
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
  const bridge = {
    browserPlaces: (wire: BrowserPlacesWire) => {
      said.push(wire);
    },
    onBrowserStill: (listener: (still: BrowserStillWire) => void) => {
      hearStill = listener;
      return () => undefined;
    },
    focusBrowserPage: () => undefined,
    onBrowserTargetUrl: () => () => undefined,
  } as unknown as Pick<
    ShellBridge,
    | "browserPlaces"
    | "onBrowserStill"
    | "focusBrowserPage"
    | "onBrowserTargetUrl"
  >;
  const places = new BrowserPlaces(layer, {
    bridge,
    floating: () => floating,
  });
  return {
    layer,
    places,
    said,
    float(now: boolean) {
      floating = now;
      places.place();
      drawFrames();
    },
    still(tab: number, rect: Rect, url = `data:still-${String(tab)}`) {
      hearStill?.({ workspaceId: "w", tab, rect, url });
    },
    covers: () => [...layer.querySelectorAll<HTMLElement>(".browser-still")],
    last: () => said.at(-1)?.pages ?? [],
  };
}

/** Let a still's decoding be heard. */
const decoded = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a covered page", () => {
  it("is said covered at once, and its place is a plain surface before its still comes", () => {
    const one = setUp();
    one.places.slot("w", 1, slotAt(LEFT));
    drawFrames();
    expect(one.last()).toEqual([
      { workspaceId: "w", tab: 1, rect: LEFT, show: "live" },
    ]);
    one.float(true);
    expect(one.last()).toEqual([
      { workspaceId: "w", tab: 1, rect: LEFT, show: "covered" },
    ]);
    const [cover] = one.covers();
    expect(cover).toBeDefined();
    expect(cover?.style.left).toBe("0px");
    expect(cover?.style.width).toBe("400px");
    expect(cover?.querySelector("img")).toBeNull();
  });

  it("draws its still in its place, for the place it was taken for only", async () => {
    const one = setUp();
    one.places.slot("w", 1, slotAt(LEFT));
    one.float(true);
    one.still(1, RIGHT);
    await decoded();
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
    one.still(1, LEFT);
    await decoded();
    expect(one.covers()[0]?.querySelector("img")?.src).toBe("data:still-1");
  });

  it("has its own cover and still side by side", async () => {
    const one = setUp();
    one.places.slot("w", 1, slotAt(LEFT));
    one.places.slot("w", 2, slotAt(RIGHT));
    one.float(true);
    expect(one.last().map((page) => page.show)).toEqual(["covered", "covered"]);
    expect(one.covers()).toHaveLength(2);
    one.still(2, RIGHT);
    await decoded();
    const [left, right] = one.covers();
    expect(left?.querySelector("img")).toBeNull();
    expect(right?.querySelector("img")?.src).toBe("data:still-2");
  });

  it("is a plain surface again after it left the screen and came back covered", async () => {
    const one = setUp();
    const slot = slotAt(LEFT);
    one.places.slot("w", 1, slot);
    one.float(true);
    one.still(1, LEFT);
    await decoded();
    one.places.slot("w", 1, undefined);
    drawFrames();
    expect(one.last()).toEqual([]);
    expect(one.covers()).toHaveLength(0);
    one.places.slot("w", 1, slot);
    drawFrames();
    expect(one.last()[0]?.show).toBe("covered");
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
  });

  it("says a still it could not draw, and stays the plain surface", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    HTMLImageElement.prototype.decode = () =>
      Promise.reject(new Error("bad picture"));
    const one = setUp();
    one.places.slot("w", 1, slotAt(LEFT));
    one.float(true);
    one.still(1, LEFT);
    await decoded();
    expect(one.covers()[0]?.querySelector("img")).toBeNull();
    expect(String(said.mock.calls[0]?.[0])).toMatch(/bad picture/u);
  });

  it("is live again once nothing floats, its cover gone a moment later", () => {
    // The timers only: the frames are this file's own (`drawFrames`).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const one = setUp();
    one.places.slot("w", 1, slotAt(LEFT));
    one.float(true);
    one.float(false);
    expect(one.last()[0]?.show).toBe("live");
    expect(one.covers()).toHaveLength(1);
    vi.advanceTimersByTime(STILL_LINGER_MS);
    expect(one.covers()).toHaveLength(0);
  });
});
