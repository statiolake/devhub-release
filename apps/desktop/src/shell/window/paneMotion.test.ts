import { describe, expect, it } from "vitest";
import {
  POINT_TO_POINT,
  PANE_MS,
  cubicBezier,
  plan,
  recede,
  type DrawnPlace,
} from "./paneMotion";

const place = (
  left: number,
  top: number,
  right: number,
  bottom: number,
  x = left,
  y = top,
): DrawnPlace => ({ rect: { left, top, right, bottom }, x, y, opacity: 1 });

describe("the curve", () => {
  it("is WinUI's point to point: monotone, no overshoot, ends on 1", () => {
    let last = 0;
    for (let i = 0; i <= 1000; i += 1) {
      const v = POINT_TO_POINT(i / 1000);
      expect(v).toBeGreaterThanOrEqual(last);
      expect(v).toBeLessThanOrEqual(1);
      last = v;
    }
    expect(POINT_TO_POINT(1)).toBe(1);
    // Half way at about 47 ms of 167, 90% at about 77 ms (docs/pane-motion.md).
    expect(POINT_TO_POINT(47 / 167)).toBeCloseTo(0.5, 1);
    expect(POINT_TO_POINT(77 / 167)).toBeCloseTo(0.9, 1);
  });

  it("solves as CSS does", () => {
    const linear = cubicBezier(0, 0, 1, 1);
    expect(linear(0.3)).toBeCloseTo(0.3, 5);
  });
});

describe("a transition", () => {
  const shown = new Map([[1, place(0, 0, 800, 600)]]);
  const next = [
    { key: 1, rest: place(0, 0, 404, 600) },
    { key: 2, rest: place(404, 0, 800, 600) },
  ];

  it("ends on the resting layout exactly, whatever the last tick was", () => {
    const t = plan({ change: { kind: "structural" }, shown, next });
    // The last rAF ticks before and after the end.
    for (const dt of [PANE_MS.structural, PANE_MS.structural + 0.4, 400]) {
      const at = t.at(dt, 2);
      for (const pane of next) expect(at.get(pane.key)).toBe(pane.rest);
    }
    expect(t.ms).toBe(PANE_MS.structural);
  });

  it("starts from what was on screen", () => {
    const t = plan({ change: { kind: "structural" }, shown, next });
    expect(t.at(0, 2).get(1)).toEqual(place(0, 0, 800, 600));
    // The new pane is uncovered in place: it never moves.
    for (const ms of [0, 30, 90, 160])
      expect(t.at(ms, 2).get(2)?.rect).toEqual(next[1].rest.rect);
  });

  it("puts every edge on device pixels, the same for panes that share it", () => {
    const t = plan({ change: { kind: "structural" }, shown, next });
    for (let ms = 0; ms < PANE_MS.structural; ms += 7) {
      const r = t.at(ms, 2).get(1)!.rect;
      for (const v of [r.left, r.top, r.right, r.bottom])
        expect((v * 2) % 1).toBe(0);
    }
  });

  it("is never past its end", () => {
    const t = plan({ change: { kind: "structural" }, shown, next });
    for (let ms = 0; ms <= PANE_MS.structural; ms += 1) {
      const r = t.at(ms, 2).get(1)!.rect;
      expect(r.right).toBeGreaterThanOrEqual(404);
      expect(r.right).toBeLessThanOrEqual(800);
    }
  });

  it("taken over mid-way starts from where it is drawn", () => {
    const first = plan({ change: { kind: "structural" }, shown, next });
    const mid = first.at(40, 2);
    // The split undone 40 ms in: pane 2 is gone, pane 1 back to whole.
    const second = plan({
      change: { kind: "structural" },
      shown: mid,
      next: [{ key: 1, rest: place(0, 0, 800, 600) }],
    });
    expect(second.at(0, 2).get(1)).toEqual(mid.get(1));
    expect(second.at(0, 2).get(2)).toEqual(mid.get(2));
    expect(second.tracks.get(2)?.role).toBe("gone");
    expect(second.at(PANE_MS.structural, 2).get(1)).toEqual(
      place(0, 0, 800, 600),
    );
  });
});

describe("a page's content", () => {
  it("slides a pane split to its left with its edge", () => {
    const shown = new Map([[1, place(0, 0, 800, 600)]]);
    const rest = place(396, 0, 800, 600, 400, 0);
    const t = plan({
      change: { kind: "structural" },
      shown,
      next: [
        { key: 2, rest: place(0, 0, 396, 600) },
        { key: 1, rest },
      ],
    });
    for (let ms = 0; ms <= PANE_MS.structural; ms += 10) {
      const p = t.at(ms, 2).get(1)!;
      // The text travels with the edge: its first column stays between
      // the edge and the half cell the edge ends past it.
      const gap = p.x - p.rect.left;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(4);
    }
    expect(t.at(0, 2).get(1)!.x).toBe(0);
    expect(t.at(PANE_MS.structural, 2).get(1)).toBe(rest);
  });
});

describe("zoom", () => {
  it("pushes the others away from the zoomed pane as it grows", () => {
    const small = { left: 0, top: 0, right: 400, bottom: 600 };
    const large = { left: 0, top: 0, right: 800, bottom: 600 };
    expect(
      recede({ left: 400, top: 0, right: 800, bottom: 600 }, small, large),
    ).toEqual({ dx: 120, dy: 0 });
  });

  it("covers and fades the others, and brings them back on unzoom", () => {
    const shown = new Map([
      [1, place(0, 0, 400, 600)],
      [2, place(400, 0, 800, 600)],
    ]);
    const zoomIn = plan({
      change: { kind: "zoom", zoomIn: true },
      shown,
      next: [{ key: 1, rest: place(0, 0, 800, 600) }],
      zoomed: 1,
    });
    const gone = zoomIn.tracks.get(2)!;
    expect(gone.role).toBe("gone");
    expect(gone.to.opacity).toBe(0);
    expect(gone.to.rect.left).toBe(520);
    // Not stretched: the other's clip keeps its size.
    expect(gone.to.rect.right - gone.to.rect.left).toBe(400);
    expect(zoomIn.ms).toBe(PANE_MS.zoom);
    const unzoom = plan({
      change: { kind: "zoom", zoomIn: false },
      shown: new Map([[1, place(0, 0, 800, 600)]]),
      next: [
        { key: 1, rest: place(0, 0, 400, 600) },
        { key: 2, rest: place(400, 0, 800, 600) },
      ],
      zoomed: 1,
    });
    const back = unzoom.tracks.get(2)!;
    expect(back.from.opacity).toBe(0);
    expect(back.from.rect.left).toBe(520);
    expect(unzoom.at(PANE_MS.zoom, 2).get(2)).toEqual(place(400, 0, 800, 600));
  });
});
