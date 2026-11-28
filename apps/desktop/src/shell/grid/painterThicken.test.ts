// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  GridPainter,
  THICKEN_DEVICE_PX,
  thickenWidth,
  type FontSpec,
} from "./painter";
import { initialGridState } from "./state";

/** A 2D context that keeps what was drawn, with the state at each call. */
function recordingCanvas() {
  const calls: {
    op: string;
    args: unknown[];
    lineWidth: number;
    strokeStyle: unknown;
    fillStyle: unknown;
    lineJoin: string;
  }[] = [];
  const state: Record<string, unknown> = {
    lineWidth: 1,
    strokeStyle: "#000",
    fillStyle: "#000",
    lineJoin: "miter",
  };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push({
          op: key,
          args,
          lineWidth: target["lineWidth"] as number,
          strokeStyle: target["strokeStyle"],
          fillStyle: target["fillStyle"],
          lineJoin: target["lineJoin"] as string,
        });
        if (key === "measureText") return { width: 0 };
        return undefined;
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  });
  const canvas = {
    width: 0,
    height: 0,
    style: {} as Record<string, string>,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, calls, state };
}

function paint(font: FontSpec, dpr: number) {
  window.devicePixelRatio = dpr;
  const painter = new GridPainter(document.createElement("div"), font);
  const state = initialGridState({
    foreground: 0xffffff,
    background: 0,
    special: 0xff0000,
  });
  state.grids.set(1, {
    id: 1,
    width: 4,
    height: 1,
    chars: ["a", "b", "─", "c"],
    hls: new Int32Array(4),
    dirty: new Set(),
  });
  const { canvas, calls, state: after } = recordingCanvas();
  painter.paintCursorInk(
    canvas,
    state,
    1,
    { row0: 0, row1: 1, col0: 0, col1: 4 },
    0xffffff,
    0,
  );
  return { painter, calls, after };
}

// jsdom draws nothing: the cell is measured from the size (`measureFont`).
HTMLCanvasElement.prototype.getContext = (() => null) as never;

const FONT: FontSpec = { family: "monospace", size: 13, lineHeight: 1 };

describe("font thicken", () => {
  it("is a stroke of THICKEN_DEVICE_PX device pixels, 0 when off", () => {
    expect(thickenWidth(undefined, 2)).toBe(0);
    expect(thickenWidth(false, 2)).toBe(0);
    expect(thickenWidth(true, 2)).toBe(THICKEN_DEVICE_PX / 2);
    expect(thickenWidth(true, 1)).toBe(THICKEN_DEVICE_PX);
  });

  it("draws text only filled when off", () => {
    const { calls } = paint(FONT, 2);
    expect(calls.filter((c) => c.op === "fillText").length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.op === "strokeText")).toEqual([]);
  });

  it("strokes each run of text over its fill, in its colour, at the width", () => {
    const { calls, after } = paint({ ...FONT, thicken: true }, 2);
    const fills = calls.filter((c) => c.op === "fillText");
    const strokes = calls.filter((c) => c.op === "strokeText");
    expect(strokes.map((c) => c.args)).toEqual(fills.map((c) => c.args));
    for (const s of strokes) {
      expect(s.lineWidth).toBe(THICKEN_DEVICE_PX / 2);
      expect(s.strokeStyle).toBe(s.fillStyle);
      expect(s.lineJoin).toBe("round");
    }
    // The box-drawing cell is a shape, not text: never stroked as a glyph.
    expect(strokes.flatMap((c) => c.args).join("")).not.toContain("─");
    expect(after["lineJoin"]).toBe("miter");
  });

  it("leaves the cell's metrics alone", () => {
    const off = paint(FONT, 2).painter.cell();
    const on = paint({ ...FONT, thicken: true }, 2).painter.cell();
    expect(on).toEqual(off);
  });

  it("is a font change, so the grids are drawn again", () => {
    const { painter } = paint(FONT, 2);
    expect(painter.setFont({ ...FONT, thicken: true })).toBe(true);
    expect(painter.setFont({ ...FONT, thicken: true })).toBe(false);
  });
});
