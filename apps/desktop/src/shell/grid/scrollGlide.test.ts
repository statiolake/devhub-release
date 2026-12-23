/**
 * A grid's view gliding after it scrolled, frame by frame, against a model
 * pane: it scrolls by whole rows (a copy-mode key), the painter's `shiftView`
 * with the snapshot of the display as it was. Each frame: where the display
 * is in the history, how far it moved, and how many of its pixel rows
 * neither the grid nor the snapshot drew.
 */
import { describe, expect, it } from "vitest";
import {
  aim,
  GLIDE_MS,
  isActive,
  isGliding,
  newScrollView,
  shiftView,
  stepGlide,
  toRow,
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
      shiftView(view, went, CH, TEXT, s.t);
      // A jump of more than a grid: the snapshot is put beside the grid.
      if (Math.abs(went * CH) > TEXT) ghostAt = s.top * CH + (view.ghost ?? 0);
    },
    run(until) {
      for (; s.t <= until; s.t += FRAME) frame();
    },
  };
  function frame() {
    const before = s.frames.at(-1);
    stepGlide(view, s.t, 1);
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

describe("a display resting where the wheel left it", () => {
  it("follows a trackpad at once, between rows, and stays there", () => {
    const view = newScrollView();
    aim(view, 7.5, true, 0);
    stepGlide(view, 16, 2, 2 * CH);
    expect(view.off).toBe(7.5);
    expect(isGliding(view)).toBe(false);
    stepGlide(view, 500, 2, 2 * CH);
    expect(view.off).toBe(7.5);
    expect(isActive(view)).toBe(true);
  });

  it("glides a notch to its rest, fastest first, and rests there", () => {
    const view = newScrollView();
    aim(view, 30, false, 0);
    const offs: number[] = [];
    for (let t = 0; t <= GLIDE_MS + 32; t += FRAME) {
      stepGlide(view, t, 1, 2 * CH);
      offs.push(view.off);
    }
    expect(offs.at(-1)).toBe(30);
    const d = offs.slice(1).map((o, i) => o - offs[i]!);
    expect(d.every((x) => x >= 0)).toBe(true);
    expect(d[0]).toBeGreaterThanOrEqual(d[3]!);
    expect(isGliding(view)).toBe(false);
  });

  it("keeps its rest on the text as the grid's view moves under it", () => {
    const view = newScrollView();
    aim(view, 25, true, 0);
    // The engine's view moved a row down: the rest is a row less from it.
    shiftView(view, 1, CH, TEXT, 16);
    expect(view.rest).toBe(25 - CH);
    expect(view.off).toBe(25 - CH);
  });

  it("never stands where nothing is drawn: past the rows drawn under the grid it waits", () => {
    const view = newScrollView();
    aim(view, 3 * CH, true, 0);
    stepGlide(view, 16, 1, 2 * CH);
    expect(view.off).toBe(2 * CH);
    stepGlide(view, 32, 1, 0);
    expect(view.off).toBe(0);
  });

  it("a key's scroll lands on the grid's row, wherever the grid goes", () => {
    const view = newScrollView();
    aim(view, 9, true, 0);
    toRow(view, 0);
    shiftView(view, 3, CH, TEXT, 16);
    expect(view.rest).toBe(0);
    for (let t = 16; t <= 400; t += FRAME) stepGlide(view, t, 1);
    expect(view.off).toBe(0);
    expect(isActive(view)).toBe(false);
  });
});
