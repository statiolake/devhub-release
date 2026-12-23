// @vitest-environment jsdom

/**
 * The painter's display as the terminal's view scrolls (`scrollGlide.ts`):
 * the snapshot taken of the grid as displayed and never drawn past a
 * resize, and the rest between rows.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { GridPainter, type FontSpec } from "./painter";
import { initialGridState, NO_CHANGES, type GridState } from "./state";

const FONT: FontSpec = { family: "monospace", size: 13, lineHeight: 1 };

beforeAll(() => {
  // A context that draws nothing, so the canvases exist.
  const ctx = new Proxy(
    {},
    {
      get: (_t, key) =>
        key === "measureText"
          ? () => ({ width: 8 })
          : key === "getImageData"
            ? () => ({ data: new Uint8ClampedArray(4) })
            : () => undefined,
      set: () => true,
    },
  );
  HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
  window.matchMedia = (() => ({ matches: false })) as never;
});

function grid(state: GridState, height: number, from: number) {
  const width = 40;
  const chars = Array.from({ length: width * height }, () => " ");
  for (let r = 0; r < height; r += 1) {
    const text = `line ${String(from + r)}`;
    for (let c = 0; c < text.length; c += 1) chars[r * width + c] = text[c]!;
  }
  state.grid = {
    width,
    height,
    chars,
    hls: new Int32Array(width * height),
    dirty: new Set(Array.from({ length: height }, (_, r) => r)),
  };
}

function newView() {
  const state = initialGridState({
    foreground: 0xffffff,
    background: 0,
    special: 0xff0000,
  });
  return { state, rows: 0, below: 0 };
}

function setup() {
  const root = document.createElement("div");
  document.body.append(root);
  const view = newView();
  const painter = new GridPainter(root, view, FONT);
  const draw = (height: number, from: number, scrolled = 0) => {
    grid(view.state, height, from);
    view.rows = height;
    painter.paint({ whole: false, scrolled });
  };
  draw(10, 1);
  const ghosts = () =>
    [...root.querySelectorAll<HTMLCanvasElement>(".grid-scroll-ghost")].filter(
      (g) => g.isConnected && g.style.display !== "none",
    );
  return { painter, draw, ghosts, view, root };
}

describe("the snapshot of a scrolled grid", () => {
  it("is drawn while the view glides, from the grid as it was displayed", () => {
    const { painter, draw, ghosts } = setup();
    draw(10, 6, 5);
    expect(painter.scrolling).toBe(true);
    expect(painter.scrollOffset).not.toBe(0);
    expect(ghosts().length).toBe(1);
  });

  it("is not taken of a screen the program wrote on", () => {
    const { painter, draw, ghosts } = setup();
    draw(10, 6);
    expect(painter.scrolling).toBe(false);
    expect(ghosts()).toEqual([]);
  });

  it("is dropped by a resize", () => {
    const { painter, draw, ghosts } = setup();
    draw(10, 6, 5);
    expect(ghosts().length).toBe(1);
    draw(8, 6);
    expect(painter.scrolling).toBe(false);
    expect(ghosts()).toEqual([]);
  });

  it("is let go once the glide is over", () => {
    const { painter, draw, ghosts } = setup();
    draw(10, 6, 5);
    const start = performance.now();
    let now = start;
    const real = performance.now.bind(performance);
    performance.now = () => now;
    try {
      for (now = start; now < start + 1000; now += 16)
        if (!painter.scrollFrame()) break;
    } finally {
      performance.now = real;
    }
    expect(painter.scrolling).toBe(false);
    expect(painter.scrollOffset).toBe(0);
    expect(ghosts()).toEqual([]);
  });
});

describe("a grid resting between rows", () => {
  it("is cut at the screen, and shows the rows drawn under it as the wheel moves it", () => {
    const { painter, draw, view, root } = setup();
    draw(12, 1);
    // The screen is two rows shorter: the rows under it are cut off.
    view.rows = 10;
    view.below = 2;
    painter.paint(NO_CHANGES);
    const canvas = root.querySelector<HTMLCanvasElement>(
      ".grid-canvas:not(.grid-scroll-ghost)",
    )!;
    expect(canvas.style.clipPath).not.toBe("");
    painter.aimScroll(7, true);
    painter.scrollFrame();
    expect(painter.scrollOffset).toBe(7);
    expect(canvas.style.transform).toBe("translateY(-7px)");
    expect(canvas.style.clipPath).toBe("");
    // At rest nothing more moves: no frame is asked for.
    expect(painter.scrolling).toBe(false);
    expect(painter.scrollRest).toBe(7);
  });
});

describe("the terminal's canvas", () => {
  it("is the one the scrolling leaves in place, whole again when it is shown after being let go", () => {
    const { painter, draw, view, root } = setup();
    const canvas = root.querySelector("canvas")!;
    const size = [canvas.width, canvas.height];
    draw(10, 6, 5);
    painter.release();
    expect([...root.querySelectorAll("*")]).toEqual([canvas]);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(canvas.style.transform).toBe("");
    grid(view.state, 10, 6);
    painter.paint(NO_CHANGES);
    expect([canvas.width, canvas.height]).toEqual(size);
  });

  it("that the page gives no 2D context is said, not left blank", () => {
    const view = newView();
    const painter = new GridPainter(document.createElement("div"), view, FONT);
    grid(view.state, 4, 1);
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    try {
      expect(() => {
        painter.paint(NO_CHANGES);
      }).toThrow(/the terminal's canvas has no 2D context/u);
    } finally {
      HTMLCanvasElement.prototype.getContext = real;
    }
  });
});
