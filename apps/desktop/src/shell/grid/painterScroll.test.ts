// @vitest-environment jsdom

/**
 * The painter's snapshot of a pane's grid as its copy mode scrolls it
 * (`scrollGlide.ts`): taken of the grid as displayed, only for a grid the
 * owner says scrolls, and never drawn past a resize.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { GridPainter, type FontSpec } from "./painter";
import {
  emptyChanges,
  initialGridState,
  type GridBox,
  type GridState,
} from "./state";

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
  state.grids.set(2, {
    id: 2,
    width,
    height,
    chars,
    hls: new Int32Array(width * height),
    dirty: new Set(Array.from({ length: height }, (_, r) => r)),
  });
}

function setup(shifted = true) {
  const root = document.createElement("div");
  document.body.append(root);
  const painter = new GridPainter(root, FONT);
  const state = initialGridState({
    foreground: 0xffffff,
    background: 0,
    special: 0xff0000,
  });
  if (shifted) painter.setShiftedGrids(new Map([[2, 120]]));
  const box = (height: number): GridBox => ({
    grid: 2,
    row: 0,
    col: 0,
    width: 40,
    height,
    z: 1,
  });
  const draw = (height: number, from: number, rows = 0) => {
    grid(state, height, from);
    const changes = emptyChanges();
    if (rows !== 0) changes.scrolled.set(2, rows);
    painter.paint(state, changes, [box(height)], false);
  };
  draw(10, 1);
  const ghosts = () =>
    [...root.querySelectorAll<HTMLCanvasElement>(".grid-scroll-ghost")].filter(
      (g) => g.isConnected && g.style.display !== "none",
    );
  return { painter, draw, ghosts, box };
}

describe("the snapshot of a scrolled grid", () => {
  it("is drawn while the view glides, from the grid as it was displayed", () => {
    const { painter, draw, ghosts } = setup();
    draw(10, 6, 5);
    expect(painter.scrolling).toBe(true);
    expect(painter.scrollOffset(2)).not.toBe(0);
    expect(ghosts().length).toBe(1);
  });

  it("is not taken of a grid the owner does not say scrolls", () => {
    const { painter, draw, ghosts } = setup(false);
    draw(10, 6, 5);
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
    const { painter, draw, ghosts, box } = setup();
    draw(10, 6, 5);
    const start = performance.now();
    let now = start;
    const real = performance.now.bind(performance);
    performance.now = () => now;
    try {
      for (now = start; now < start + 1000; now += 16)
        if (!painter.scrollFrame([box(10)])) break;
    } finally {
      performance.now = real;
    }
    expect(painter.scrolling).toBe(false);
    expect(painter.scrollOffset(2)).toBe(0);
    expect(ghosts()).toEqual([]);
  });
});

describe("a grid's canvas", () => {
  it("that the page gives no 2D context is said, not left blank", () => {
    const root = document.createElement("div");
    const painter = new GridPainter(root, FONT);
    const state = initialGridState({
      foreground: 0xffffff,
      background: 0,
      special: 0xff0000,
    });
    grid(state, 4, 1);
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    try {
      expect(() =>
        painter.paint(
          state,
          emptyChanges(),
          [{ grid: 2, row: 0, col: 0, width: 40, height: 4, z: 1 }],
          false,
        ),
      ).toThrow(/grid 2's canvas has no 2D context/u);
    } finally {
      HTMLCanvasElement.prototype.getContext = real;
    }
  });
});
