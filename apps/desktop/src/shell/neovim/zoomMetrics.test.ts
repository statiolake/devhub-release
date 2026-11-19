/**
 * The Agent panes' zoom is a page zoom (`model/terminalZoom.ts`): a page at
 * 150 % lays its CSS pixels out 1.5 window pixels each, and its device pixel
 * ratio is the screen's times 1.5. The font is the same CSS size, so the cell
 * is the same `cellMetrics` on more device pixels — measured and rounded once,
 * on the device pixels the zoomed text is drawn on.
 *
 * What that has to give, asserted at every step of the ladder: the row, in
 * device pixels, is the font's line box scaled, within one device pixel, so
 * the leading never drifts against the glyphs; the cell is the same width and
 * height in CSS pixels to within a device pixel, so a pane of the same window
 * size holds `1 / zoom` as many cells across and down; and a Neovim
 * `linespace` grows with it. The old zoom (a pixel offset on the font size)
 * is measured beside it for the numbers in `docs/neovim-editor.md`.
 */

import { describe, expect, it } from "vitest";
import { cellMetrics, type FontSpec } from "./painter";
import { gridSizeFor } from "./gridSize";
import { TERMINAL_ZOOM_STEPS } from "../../model/terminalZoom";

/**
 * JetBrains Mono's line box at 13 px as Chromium reports it (ascent,
 * descent, advance; measured under Xvfb), per CSS pixel of font size.
 */
const PER_PX = { ascent: 1.02, descent: 0.3, advance: 0.6 };

function fontAt(size: number) {
  return {
    ascent: PER_PX.ascent * size,
    descent: PER_PX.descent * size,
    advance: PER_PX.advance * size,
  };
}

const SCREEN_DPR = 2;
const SIZE = 13;

describe("the zoomed cell", () => {
  for (const lineHeight of [1, 1.2, 1.5]) {
    it(`is the line box scaled, within a device pixel, at line height ${String(lineHeight)}`, () => {
      const spec: FontSpec = { family: "", size: SIZE, lineHeight };
      const ratios: number[] = [];
      for (const percent of TERMINAL_ZOOM_STEPS) {
        const zoom = percent / 100;
        const dpr = SCREEN_DPR * zoom;
        const m = cellMetrics(spec, fontAt(SIZE), dpr);
        const deviceHeight = m.height * dpr;
        const ideal =
          (PER_PX.ascent + PER_PX.descent) * SIZE * dpr * lineHeight;
        // Rounded once, on the device pixels it is drawn on: the line box up
        // to the next whole one, then the leading floored.
        expect(Math.abs(deviceHeight - ideal)).toBeLessThan(lineHeight);
        // In window pixels, the row over the font size on screen.
        ratios.push(deviceHeight / (SIZE * dpr));
        // The column likewise: the font's advance scaled, to the nearest
        // device pixel.
        const idealWidth = PER_PX.advance * SIZE * dpr;
        expect(Math.abs(m.width * dpr - idealWidth)).toBeLessThanOrEqual(0.5);
      }
      // The same proportion at every step: within one device pixel of the
      // smallest row, over the font's size.
      const spread = Math.max(...ratios) - Math.min(...ratios);
      expect(spread).toBeLessThan(lineHeight / (SIZE * SCREEN_DPR * 0.67));
    });
  }

  it("grows a Neovim linespace with the zoom", () => {
    const spec: FontSpec = {
      family: "",
      size: SIZE,
      lineHeight: 1,
      linespace: 4,
    };
    const base = cellMetrics(spec, fontAt(SIZE), SCREEN_DPR);
    const zoomed = cellMetrics(spec, fontAt(SIZE), SCREEN_DPR * 2);
    // Device pixels: twice as many for twice the zoom, to one.
    expect(
      Math.abs(zoomed.height * SCREEN_DPR * 2 - 2 * base.height * SCREEN_DPR),
    ).toBeLessThanOrEqual(1);
  });

  /**
   * The grid Neovim is resized to (`ui_try_resize`) and tmux is told: a pane
   * of the same window size, in a page zoomed by `zoom`, is `size / zoom`
   * CSS pixels, so it holds as many of the zoomed cells as fill it — fewer
   * as the zoom grows — and the same number for both, since both draw in
   * one cell.
   */
  it("holds a grid that fills the pane and shrinks as the zoom grows", () => {
    const spec: FontSpec = { family: "", size: SIZE, lineHeight: 1.2 };
    const window = { width: 1200, height: 800 };
    let last = { cols: Infinity, rows: Infinity };
    for (const percent of TERMINAL_ZOOM_STEPS) {
      const zoom = percent / 100;
      const cell = cellMetrics(spec, fontAt(SIZE), SCREEN_DPR * zoom);
      const grid = gridSizeFor(window.width / zoom, window.height / zoom, cell);
      // In window pixels, the grid is the pane, short of it by under a cell.
      const across = grid.cols * cell.width * zoom;
      const down = grid.rows * cell.height * zoom;
      expect(across).toBeLessThanOrEqual(window.width + zoom);
      expect(window.width - across).toBeLessThan(cell.width * zoom);
      expect(down).toBeLessThanOrEqual(window.height + zoom);
      expect(window.height - down).toBeLessThan(cell.height * zoom);
      expect(grid.cols).toBeLessThanOrEqual(last.cols);
      expect(grid.rows).toBeLessThanOrEqual(last.rows);
      last = grid;
    }
    // 100 % and 200 %: half the cells across and down, to two (each cell
    // is whole device pixels at its own zoom).
    const at = (zoom: number) =>
      gridSizeFor(
        window.width / zoom,
        window.height / zoom,
        cellMetrics(spec, fontAt(SIZE), SCREEN_DPR * zoom),
      );
    expect(Math.abs(at(2).cols - at(1).cols / 2)).toBeLessThanOrEqual(2);
    expect(Math.abs(at(2).rows - at(1).rows / 2)).toBeLessThanOrEqual(2);
  });

  /**
   * The old zoom, a pixel offset on the font size, on the same font: the
   * grid's row kept to the font, but every length outside the grid — a
   * `linespace`, a float's 4 px padding, a badge's 18 px line — stayed put
   * as the text grew. Measured here for `linespace`, the one the cell owns.
   */
  it("was not proportional as a font size offset, with a linespace", () => {
    const at = (size: number) =>
      cellMetrics(
        { family: "", size, lineHeight: 1, linespace: 2 },
        fontAt(size),
        SCREEN_DPR,
      ).height / size;
    expect(at(13) - at(24)).toBeGreaterThan(0.05);
  });
});
