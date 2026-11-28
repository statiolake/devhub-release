import { describe, expect, it } from "vitest";
import { terminalCellFont } from "./cellFont";
import { cellMetrics } from "./painter";

// Source Code Pro at 12 px as Chrome reports its line box: an ascent of 11
// and a descent of 4 on Linux (12 and 3 on macOS), an advance of 7.2.
const SCP_12 = { ascent: 11, descent: 4, advance: 7.2 };

const TERMINAL = terminalCellFont({
  terminalFontFamily: "'Source Code Pro', 'Hiragino Sans W3'",
  terminalFontSize: 12,
  terminalLineHeight: 1.1,
});

describe("cell metrics", () => {
  it("is xterm.js' row: the line box on device pixels times the line height, floored", () => {
    const m = cellMetrics(TERMINAL, SCP_12, 2);
    // 30 × 1.1 = 33 device pixels; a linespace of round(12 × 0.1) = 1 css
    // pixel made it 32.
    expect(m.height).toBe(16.5);
    expect(m.width).toBe(7);
    expect(cellMetrics(TERMINAL, SCP_12, 1).height).toBe(16);
  });

  it("centres the line box in the row, on a device pixel", () => {
    const m = cellMetrics(TERMINAL, SCP_12, 2);
    // 3 device pixels of leading: 2 above (rounded as xterm.js rounds), 1 below.
    expect(m.textTop).toBe(1);
    expect(m.baseline).toBe(12);
    const mac = cellMetrics(TERMINAL, { ...SCP_12, ascent: 12, descent: 3 }, 2);
    expect(mac.baseline).toBe(13);
    expect(mac.height).toBe(16.5);
  });

  it("is the line box alone at a line height of 1", () => {
    const m = cellMetrics({ ...TERMINAL, lineHeight: 1 }, SCP_12, 2);
    expect(m.height).toBe(15);
    expect(m.textTop).toBe(0);
    expect(m.baseline).toBe(11);
  });
});

describe("the cell font", () => {
  it("is thickened when the appearance says", () => {
    expect(TERMINAL.thicken).toBeUndefined();
    const thick = terminalCellFont({ terminalFontThicken: true });
    expect(thick.thicken).toBe(true);
  });

  it("is the terminal's for the panes, families normalised as CSS", () => {
    expect(TERMINAL).toEqual({
      family: `"Source Code Pro", "Hiragino Sans W3", ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace`,
      size: 12,
      lineHeight: 1.1,
    });
    expect(terminalCellFont(undefined)).toMatchObject({
      size: 13,
      lineHeight: 1,
    });
  });
});
