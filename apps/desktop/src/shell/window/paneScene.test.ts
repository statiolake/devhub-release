import { aPageId } from "../../model/ids.testKit";
import { describe, expect, it } from "vitest";
import { PANE_MS } from "./paneMotion";
import { RESIZE_STEP_CELLS } from "../../model/paneCommands";
import { edgesOf, type LayoutRect } from "../../model/geometry";
import {
  glanceLeft,
  glancesArrived,
  changeBetween,
  goesOnStepping,
  restingPlace,
  sceneTransition,
  uncoveredBy,
  type PaneScene,
} from "./paneScene";

const body: LayoutRect = { x: 0, y: 36, width: 808, height: 600 };
const scene = (
  panes: Record<string, LayoutRect>,
  more: Partial<PaneScene> = {},
): PaneScene => ({
  body,
  tab: 0,
  tabs: 1,
  zoomed: undefined,
  cell: { width: 8, height: 16 },
  panes: new Map(Object.entries(panes).map(([id, box]) => [aPageId(id), box])),
  ...more,
});
const whole = { x: 8, y: 36, width: 792, height: 592 };
const left = { x: 8, y: 36, width: 392, height: 592 };
const right = { x: 408, y: 36, width: 392, height: 592 };
const shownOf = (s: PaneScene) =>
  new Map([...s.panes].map(([id, box]) => [id, restingPlace(box)]));

describe("how one picture of a tree turns into the next", () => {
  it("is at once with nothing before, in another tab, or in another rectangle", () => {
    const one = scene({ a: whole });
    expect(changeBetween(undefined, one)).toBe("at once");
    expect(changeBetween(one, scene({ b: whole }, { tab: 1, tabs: 2 }))).toBe(
      "at once",
    );
    expect(
      changeBetween(
        one,
        scene({ a: whole }, { body: { ...body, width: 900 } }),
      ),
    ).toBe("at once");
  });

  it("is a split, a close, a zoom, a step, or nothing", () => {
    const one = scene({ a: whole });
    const two = scene({ a: left, b: right });
    expect(changeBetween(one, two)).toEqual({ kind: "structural" });
    expect(changeBetween(two, one)).toEqual({ kind: "structural" });
    expect(
      changeBetween(two, scene({ a: whole }, { zoomed: aPageId("a") })),
    ).toEqual({
      kind: "zoom",
      zoomIn: true,
    });
    expect(
      changeBetween(scene({ a: whole }, { zoomed: aPageId("a") }), two),
    ).toEqual({
      kind: "zoom",
      zoomIn: false,
    });
    const stepped = scene({
      a: { ...left, width: 412 },
      b: { ...right, x: 428, width: 372 },
    });
    expect(changeBetween(two, stepped)).toEqual({ kind: "step" });
    // One press sizes by five cells either way, a cell's rounding over it.
    const top = { ...whole, height: 292 };
    const bottom = { ...whole, y: 336, height: 292 };
    const stacked = scene({ a: top, b: bottom });
    const by = (px: number) =>
      scene({
        a: { ...top, height: 292 + px },
        b: { ...bottom, y: 336 + px, height: 292 - px },
      });
    expect(changeBetween(stacked, by(RESIZE_STEP_CELLS * 16))).toEqual({
      kind: "step",
    });
    expect(changeBetween(stacked, by(2 * RESIZE_STEP_CELLS * 16))).toEqual({
      kind: "structural",
    });
    expect(changeBetween(two, scene({ a: right, b: left }))).toEqual({
      kind: "structural",
    });
    expect(changeBetween(two, scene({ a: left, b: right }))).toBe("same");
  });
});

describe("a held key's steps", () => {
  const two = scene({ a: left, b: right });
  const goesOn = (after: PaneScene, sinceStep: number) =>
    goesOnStepping(changeBetween(two, after), two, after, sinceStep);
  const by = (px: number) =>
    scene({
      a: { ...left, width: left.width + px },
      b: { ...right, x: right.x + px, width: right.width - px },
    });

  it("go on with one step, or several drawn as one", () => {
    expect(goesOn(by(RESIZE_STEP_CELLS * 8), 30)).toBe(true);
    expect(goesOn(by(3 * RESIZE_STEP_CELLS * 8), 30)).toBe(true);
  });

  it("end with a pause, and are not a split, a zoom or nothing", () => {
    expect(goesOn(by(RESIZE_STEP_CELLS * 8), 250)).toBe(false);
    expect(goesOn(scene({ a: left, c: right }), 30)).toBe(false);
    expect(goesOn(scene({ a: whole }, { zoomed: aPageId("a") }), 30)).toBe(
      false,
    );
    expect(goesOn(two, 30)).toBe(false);
  });

  it("end with a swap or a move, which is seen however soon it comes", () => {
    expect(goesOn(scene({ a: right, b: left }), 30)).toBe(false);
    const upper = { ...whole, height: 292 };
    const lower = { ...whole, y: 336, height: 292 };
    expect(goesOn(scene({ a: upper, b: lower }), 30)).toBe(false);
  });
});

describe("a split's tracks", () => {
  const before = scene({ a: whole });
  const after = scene({ a: left, b: right });
  const transition = sceneTransition({
    change: { kind: "structural" },
    shown: shownOf(before),
    before,
    after,
  });

  it("start at what was seen and end at the layout", () => {
    const first = transition.at(0, 1);
    expect(first.get(aPageId("a"))?.rect).toEqual(edgesOf(whole));
    const last = transition.at(PANE_MS.structural, 1);
    expect(last.get(aPageId("a"))).toEqual(restingPlace(left));
    expect(last.get(aPageId("b"))).toEqual(restingPlace(right));
    const middle = transition
      .at(PANE_MS.structural / 2, 1)
      .get(aPageId("a"))!.rect;
    expect(middle.right).toBeLessThan(edgesOf(whole).right);
    expect(middle.right).toBeGreaterThan(edgesOf(left).right);
  });

  it("uncover the new pane from the side the split pane's edge leaves last", () => {
    const cover = transition.tracks.get(aPageId("a"))!;
    expect(
      uncoveredBy(
        edgesOf(right),
        [{ from: cover.from.rect, to: cover.to.rect }],
        8,
      ),
    ).toEqual({ top: 0, right: 0, bottom: 0, left: 392 });
  });

  it("a pane nothing was over is not uncovered by an edge", () => {
    expect(
      uncoveredBy(
        edgesOf(right),
        [{ from: edgesOf(left), to: edgesOf(left) }],
        8,
      ),
    ).toBeUndefined();
  });

  it("a pane that comes between two is uncovered from their old boundary to both sides, a column beside it as one", () => {
    const at = (left: number, right: number, top = 0, bottom = 100) => ({
      left,
      right,
      top,
      bottom,
    });
    // a | (b over c), 0 to 308; x comes between them.
    const a = { from: at(0, 150), to: at(0, 97) };
    const b = { from: at(158, 308, 0, 46), to: at(211, 308, 0, 46) };
    const c = { from: at(158, 308, 54, 100), to: at(211, 308, 54, 100) };
    const x = at(105, 203);
    expect(uncoveredBy(x, [a, b, c], 8)).toEqual({
      left: 45,
      right: 45,
      top: 0,
      bottom: 0,
    });
    // Half the column does not hide the side.
    expect(uncoveredBy(x, [a, b], 8)).toMatchObject({ left: 45, right: 0 });
  });
});

describe("a zoom's tracks", () => {
  const before = scene({ a: left, b: right });
  const after = scene({ a: whole }, { zoomed: aPageId("a") });
  it("grow the zoomed pane from its rectangle and send the other away, fading", () => {
    const transition = sceneTransition({
      change: { kind: "zoom", zoomIn: true },
      shown: shownOf(before),
      before,
      after,
    });
    expect(transition.ms).toBe(PANE_MS.zoom);
    expect(transition.tracks.get(aPageId("a"))?.from.rect).toEqual(
      edgesOf(left),
    );
    expect(transition.tracks.get(aPageId("a"))?.to).toEqual(
      restingPlace(whole),
    );
    const other = transition.tracks.get(aPageId("b"))!;
    expect(other.role).toBe("gone");
    expect(other.to.opacity).toBe(0);
    expect(other.to.rect.left).toBeGreaterThan(other.from.rect.left);
  });
});

describe("a glance", () => {
  const tops = (entries: [string, string[]][]) =>
    new Map(entries.map(([id, under]) => [aPageId(id), under.map(aPageId)]));

  it("arrives as a pane that covers one that was shown", () => {
    const before = tops([
      ["term", []],
      ["other", []],
    ]);
    const after = tops([
      ["file", ["term"]],
      ["other", []],
    ]);
    expect(glancesArrived(before, after)).toEqual(["file"]);
    expect(glanceLeft(before, after)).toBe(false);
  });

  it("leaves when a pane that was covered is shown again", () => {
    const before = tops([["file", ["term"]]]);
    const after = tops([["term", []]]);
    expect(glanceLeft(before, after)).toBe(true);
    expect(glancesArrived(before, after)).toEqual([]);
  });

  it("is not a split, a close or a pane that only changed", () => {
    expect(
      glanceLeft(
        tops([["a", []]]),
        tops([
          ["a", []],
          ["b", []],
        ]),
      ),
    ).toBe(false);
    expect(
      glancesArrived(
        tops([["a", []]]),
        tops([
          ["a", []],
          ["b", []],
        ]),
      ),
    ).toEqual([]);
    expect(
      glanceLeft(
        tops([
          ["a", []],
          ["b", []],
        ]),
        tops([["a", []]]),
      ),
    ).toBe(false);
  });
});
