// @vitest-environment jsdom

/**
 * The painter's snapshot of a window as Neovim scrolls it (`smoothScroll.ts`):
 * taken only of the window's own buffer at its own size, and never drawn
 * past a buffer switch or a resize.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { GridPainter, type FontSpec } from "./painter";
import {
  applyRedraw,
  initialUiState,
  layoutGrids,
  type NeovimUiState,
} from "./redraw";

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

function setup() {
  const root = document.createElement("div");
  document.body.append(root);
  const painter = new GridPainter(root, FONT);
  const state = initialUiState();
  const lines = (from: number) =>
    Array.from({ length: 10 }, (_, r) => [2, r, 0, [[`line ${from + r}`]]]);
  const draw = (batches: unknown[]) => {
    const changes = applyRedraw(state, batches);
    painter.paint(state, changes, layoutGrids(state), false);
    return changes;
  };
  draw([
    ["grid_resize", [1, 40, 12], [2, 40, 10]],
    ["win_pos", [2, 1000, 0, 0, 40, 10]],
    ["grid_line", ...lines(1)],
    ["win_viewport", [2, 1000, 0, 10, 0, 0, 500, 0]],
    ["flush", []],
  ]);
  const ghosts = () =>
    [...root.querySelectorAll<HTMLCanvasElement>(".nvim-scroll-ghost")].filter(
      (g) => g.isConnected && g.style.display !== "none",
    );
  return { painter, state, draw, lines, ghosts };
}

function scrolled(state: NeovimUiState, rows: number, top: number) {
  void state;
  return ["win_viewport", [2, 1000, top, top + 10, top, 0, 500, rows]];
}

describe("the snapshot of a scrolled window", () => {
  it("is drawn while <C-d> glides, from the window's own grid", () => {
    const { painter, state, draw, lines, ghosts } = setup();
    draw([
      ["grid_scroll", [2, 0, 10, 0, 40, 5, 0]],
      ["grid_line", ...lines(6)],
      scrolled(state, 5, 5),
      ["flush", []],
    ]);
    expect(painter.scrollView(2)?.ghost).toBeDefined();
    expect(ghosts().length).toBe(1);
  });

  it("is not taken across a buffer switch", () => {
    const { painter, state, draw, lines, ghosts } = setup();
    // DevHub's Lua says so from BufWinEnter, before the redraw.
    draw([["devhub_win_buffer", [1000]]]);
    const changes = draw([
      ["grid_line", ...lines(200)],
      scrolled(state, 199, 199),
      ["flush", []],
    ]);
    expect(changes.scrolled.get(2)).toBe(199);
    expect(painter.scrollView(2)).toBeUndefined();
    expect(ghosts()).toEqual([]);
  });

  it("is dropped by a switch while one glides", () => {
    const { painter, state, draw, lines, ghosts } = setup();
    draw([
      ["grid_scroll", [2, 0, 10, 0, 40, 5, 0]],
      ["grid_line", ...lines(6)],
      scrolled(state, 5, 5),
      ["flush", []],
    ]);
    expect(ghosts().length).toBe(1);
    draw([
      ["devhub_win_buffer", [1000]],
      ["grid_line", ...lines(300)],
      scrolled(state, 50, 55),
      ["flush", []],
    ]);
    expect(painter.scrollView(2)).toBeUndefined();
    expect(ghosts()).toEqual([]);
  });

  it("is dropped by a resize", () => {
    const { painter, state, draw, lines, ghosts } = setup();
    draw([
      ["grid_scroll", [2, 0, 10, 0, 40, 5, 0]],
      ["grid_line", ...lines(6)],
      scrolled(state, 5, 5),
      ["flush", []],
    ]);
    draw([
      ["grid_resize", [2, 40, 8]],
      ["win_pos", [2, 1000, 0, 0, 40, 8]],
      ["grid_line", ...lines(6).slice(0, 8)],
      ["flush", []],
    ]);
    expect(painter.scrollView(2)).toBeUndefined();
    expect(ghosts()).toEqual([]);
  });

  it("in a short file shows Neovim's own rows past its end", () => {
    const { painter, state, draw, ghosts } = setup();
    draw([
      ["grid_scroll", [2, 0, 10, 0, 40, 8, 0]],
      [
        "grid_line",
        [2, 0, 0, [["line 9"]]],
        [2, 1, 0, [["line 10"]]],
        ...Array.from({ length: 8 }, (_, r) => [2, r + 2, 0, [["~"]]]),
      ],
      scrolled(state, 8, 8),
      ["flush", []],
    ]);
    // The grid as Neovim drew it, `~` included, and the snapshot of the
    // rows above it: nothing else.
    expect(state.grids.get(2)?.chars[2 * 40]).toBe("~");
    expect(ghosts().length).toBeLessThanOrEqual(1);
    expect(painter.scrollView(2)?.ghost).toBeLessThanOrEqual(0);
  });
});
