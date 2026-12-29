// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  GridPainter,
  THICKEN_DEVICE_PX,
  thickenWidth,
  type FontSpec,
} from "./painter";
import { initialGridState } from "./state";
import { fakeOf } from "../../model/fake.testKit";

const sizeOf = (font: unknown) =>
  Number.parseFloat(/([\d.]+)px/.exec(String(font))?.[1] ?? "0");

/** A 2D context that keeps what was drawn, with the state at each call. */
function recordingCanvas(advances: Readonly<Record<string, number>> = {}) {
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
        if (key === "measureText") {
          return {
            width: advances[String(args[0])] ?? sizeOf(target["font"]) * 0.6,
            actualBoundingBoxLeft: 0,
            actualBoundingBoxRight: 2,
            // A letter seven tenths of its font's size tall.
            actualBoundingBoxAscent: sizeOf(target["font"]) * 0.7,
            actualBoundingBoxDescent: 0,
          };
        }
        return undefined;
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  });
  const canvas = fakeOf<HTMLCanvasElement>("HTMLCanvasElement", {
    width: 0,
    height: 0,
    style: {} as Record<string, string>,
    getContext: () => ctx,
  });
  return { canvas, calls, state };
}

function paint(
  font: FontSpec,
  dpr: number,
  chars = ["a", "b", "─", "c"],
  advances?: Readonly<Record<string, number>>,
) {
  window.devicePixelRatio = dpr;
  const state = initialGridState({
    foreground: 0xffffff,
    background: 0,
    special: 0xff0000,
  });
  state.grid = {
    width: chars.length,
    height: 1,
    chars,
    hls: new Int32Array(chars.length),
    dirty: new Set(),
  };
  const painter = new GridPainter(
    document.createElement("div"),
    { state, rows: 1, below: 0 },
    font,
  );
  const { canvas, calls, state: after } = recordingCanvas(advances);
  painter.paintCursorInk(
    canvas,
    { row: 0, col0: 0, col1: chars.length },
    0xffffff,
    0,
  );
  return { painter, calls, after };
}

// jsdom draws nothing: the cell is measured from the size (`measureFont`).
HTMLCanvasElement.prototype.getContext = () => null;

const FONT: FontSpec = { family: "monospace", size: 13, lineHeight: 1 };

it("places narrow two-cell advances consistently in cursor ink and preedit", () => {
  const advances = { "。": 12, 漢: 18, ｶ: 6 };
  const { painter, calls } = paint(
    FONT,
    1,
    ["A", "。", "", "漢", "", "ｶ"],
    advances,
  );
  const { width } = painter.cell();
  const origins = (recorded: typeof calls) =>
    recorded
      .filter((call) => call.op === "fillText")
      .map((call) => call.args.slice(0, 2));

  // The punctuation's ink is only 2 px wide. Its origin moves by half the
  // spare advance, retaining its position inside the glyph.
  const expected = [
    ["A", 0],
    ["。", width + (width * 2 - advances["。"]) / 2],
    ["漢", 3 * width],
    ["ｶ", 5 * width],
  ];
  expect(origins(calls)).toEqual(expected);

  const preedit = recordingCanvas(advances);
  painter.paintPreedit(
    preedit.canvas,
    {
      chars: [
        { ch: "A", col: 0, cells: 1 },
        { ch: "。", col: 1, cells: 2 },
        { ch: "漢", col: 3, cells: 2 },
        { ch: "ｶ", col: 5, cells: 1 },
      ],
      cells: 6,
    },
    0xffffff,
    0,
  );
  expect(origins(preedit.calls)).toEqual(expected);
});

describe("a character another font draws, at another width", () => {
  // The cell is 6 wide.
  const font = { ...FONT, size: 10 };
  const advances = { "\u28ff": 7, "\u2387": 10, "\u279c": 5 };
  const texts = (chars: string[]) =>
    paint(font, 1, chars, advances)
      .calls.filter((c) => c.op === "fillText")
      .map(({ args: [text, x, , most] }) => [text, x, most]);

  it("is drawn in its own cell, condensed to it, and moves nothing after it", () => {
    expect(texts([..."ab\u28ff\u28ffcd"])).toEqual([
      ["ab", 0, undefined],
      ["\u28ff", 12, 6],
      ["\u28ff", 18, 6],
      ["cd", 24, undefined],
    ]);
  });

  it("may reach half into a blank after it", () => {
    expect(texts([..."\u28ff a"])).toEqual([
      ["\u28ff", 0, undefined],
      [" a", 6, undefined],
    ]);
    expect(texts([..."\u2387 a"])).toEqual([
      ["\u2387", 0, 9],
      [" a", 6, undefined],
    ]);
  });

  it("keeps its shape when it is narrower than the cell", () => {
    expect(texts([..."\u279cab"])).toEqual([
      ["\u279c", 0, undefined],
      ["ab", 6, undefined],
    ]);
  });

  it("leaves the font's own characters one run", () => {
    expect(texts([..."a\u2192b\u2713c"])).toEqual([
      ["a\u2192b\u2713c", 0, undefined],
    ]);
  });

  it("is measured once, and again when the font or the density changes", () => {
    const { painter, calls } = paint(font, 1, ["\u28ff", "a"], advances);
    const measured = () => {
      const { canvas, calls: next } = recordingCanvas(advances);
      const span = { row: 0, col0: 0, col1: 2 };
      painter.paintCursorInk(canvas, span, 0xffffff, 0);
      return next.filter((c) => c.op === "measureText").length;
    };
    expect(calls.filter((c) => c.op === "measureText")).toHaveLength(2);
    expect(measured()).toBe(0);
    painter.setFont({ ...font, size: 20 });
    expect(measured()).toBe(2);
    window.devicePixelRatio = 2;
    painter.syncDevicePixelRatio();
    expect(measured()).toBe(2);
    expect(measured()).toBe(0);
  });
});

it("sizes an icon by the font it is drawn in, whatever the font was before", () => {
  const icon = "\uf121";
  const small = { ...FONT, size: 12 };
  const large = { ...FONT, size: 60 };
  const advances = { [icon]: large.size };
  const scales = (from: FontSpec) => {
    const { painter } = paint(from, 1, [icon, "x"], advances);
    painter.setFont(large);
    const { canvas, calls } = recordingCanvas(advances);
    painter.paintCursorInk(canvas, { row: 0, col0: 0, col1: 2 }, 0xffffff, 0);
    return calls.filter((c) => c.op === "scale").map((c) => c.args);
  };
  expect(scales(small)).toHaveLength(1);
  expect(scales(small)).toEqual(scales(large));
});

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
