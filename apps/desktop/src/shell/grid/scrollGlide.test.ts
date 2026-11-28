/**
 * A grid's view gliding after it scrolled, frame by frame, against a model
 * pane: it scrolls by whole rows (a copy-mode key), the painter's `shifted`
 * with the snapshot of the display as it was. Each frame: where the display
 * is in the history, how far it moved, and how many of its pixel rows
 * neither the grid nor the snapshot drew.
 */
import { describe, expect, it } from "vitest";
import {
  GLIDE_MS,
  isActive,
  newScrollView,
  shifted,
  step,
  type ScrollView,
} from "./scrollGlide";

const CH = 20;
const ROWS = 30;
const TEXT = ROWS * CH;
const FRAME = 16;

interface Frame {
  readonly t: number;
  /** The display's top, in px from the history's first row. */
  readonly at: number;
  /** Pixel rows nothing drew (the ground). */
  readonly bare: number;
  /** Pixel rows the snapshot drew from anywhere but where it was taken. */
  readonly wrong: number;
}

interface Sim {
  readonly view: ScrollView;
  top: number;
  readonly frames: Frame[];
  key(rows: number): void;
  run(until: number): void;
  t: number;
}

function sim(lines = 100_000): Sim {
  const view = newScrollView();
  // The snapshot's top, in history px, where it was taken.
  let ghostAt: number | undefined;
  const s: Sim = {
    view,
    top: 0,
    frames: [],
    t: 0,
    key(rows) {
      const to = Math.min(lines - 1, Math.max(0, s.top + rows));
      const went = to - s.top;
      if (went === 0) return;
      ghostAt = s.top * CH + view.off;
      s.top = to;
      shifted(view, went, CH, TEXT, s.t);
      // A jump of more than a grid: the snapshot is put beside the grid.
      if (Math.abs(went * CH) > TEXT) ghostAt = s.top * CH + (view.ghost ?? 0);
    },
    run(until) {
      for (; s.t <= until; s.t += FRAME) frame();
    },
  };
  function frame() {
    const before = s.frames.at(-1);
    step(view, s.t, CH, 1);
    const off = view.off;
    let bare = 0;
    let wrong = 0;
    for (let y = 0; y < TEXT; y += 1) {
      const p = off + y;
      if (p >= 0 && p < TEXT) continue;
      const g = view.ghost;
      if (g !== undefined && p >= g && p < g + TEXT) {
        if (ghostAt === undefined || ghostAt !== s.top * CH + g) wrong += 1;
        continue;
      }
      bare += 1;
    }
    const at = s.top * CH + off;
    if (before === undefined || before.t !== s.t)
      s.frames.push({ t: s.t, at, bare, wrong });
  }
  return s;
}

function moves(frames: readonly Frame[]): number[] {
  return frames.slice(1).map((f, i) => f.at - frames[i]!.at);
}

describe("a grid's view gliding after it scrolled", () => {
  it("is at rest on its grid until it scrolls", () => {
    const s = sim();
    s.run(64);
    expect(isActive(s.view)).toBe(false);
    expect(s.view.off).toBe(0);
  });

  it("glides from the grid and its snapshot only, fastest first, to rest", () => {
    const s = sim();
    s.run(32);
    s.key(15);
    s.run(s.t + GLIDE_MS + 100);
    const d = moves(s.frames.slice(2));
    expect(d.filter((x) => x > 0).length).toBeGreaterThan(3);
    expect(d[0]).toBeGreaterThanOrEqual(d[3]!);
    expect(s.frames.every((f) => f.bare === 0 && f.wrong === 0)).toBe(true);
    expect(s.view.off).toBe(0);
    expect(isActive(s.view)).toBe(false);
  });

  it("a scroll mid-glide is taken on in the frame it comes, at speed", () => {
    const s = sim();
    s.run(32);
    s.key(15);
    s.run(s.t + 32);
    const v = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    s.key(15);
    s.run(s.t);
    const now = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    expect(now).toBeGreaterThan(0);
    expect(now).toBeLessThanOrEqual(v);
    s.run(s.t);
    const next = s.frames.at(-1)!.at - s.frames.at(-2)!.at;
    expect(next).toBeGreaterThan(now);
    s.run(s.t + 300);
    expect(s.top).toBe(30);
    expect(s.view.off).toBe(0);
  });

  it("a big jump slides one grid, never through rows not drawn", () => {
    const s = sim();
    s.run(32);
    s.key(5000);
    expect(Math.abs(s.view.off)).toBeLessThanOrEqual(TEXT);
    s.run(s.t + 300);
    expect(s.frames.every((f) => f.bare === 0)).toBe(true);
    expect(s.view.off).toBe(0);
    expect(s.top).toBe(5000);
  });

  it("glides back up as it glides down", () => {
    const s = sim();
    s.key(100);
    s.run(s.t + 400);
    s.key(-20);
    s.run(s.t + 400);
    expect(s.frames.every((f) => f.bare === 0 && f.wrong === 0)).toBe(true);
    expect(s.view.off).toBe(0);
    expect(s.top).toBe(80);
  });
});
