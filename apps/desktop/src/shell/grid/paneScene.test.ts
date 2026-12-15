import { describe, expect, it } from "vitest";
import { PANE_MS } from "./paneMotion";
import {
  glanceLeft,
  glancesArrived,
  changeBetween,
  rectOf,
  restingPlace,
  sceneTransition,
  uncoveredBy,
  type PaneScene,
  type SceneRect,
} from "./paneScene";

const body: SceneRect = { x: 0, y: 36, width: 808, height: 600 };
const scene = (
  panes: Record<string, SceneRect>,
  more: Partial<PaneScene> = {},
): PaneScene => ({
  body,
  tab: 0,
  tabs: 1,
  zoomed: undefined,
  panes: new Map(Object.entries(panes)),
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
    expect(changeBetween(two, scene({ a: whole }, { zoomed: "a" }))).toEqual({
      kind: "zoom",
      zoomIn: true,
    });
    expect(changeBetween(scene({ a: whole }, { zoomed: "a" }), two)).toEqual({
      kind: "zoom",
      zoomIn: false,
    });
    const stepped = scene({
      a: { ...left, width: 412 },
      b: { ...right, x: 428, width: 372 },
    });
    expect(changeBetween(two, stepped)).toEqual({ kind: "step" });
    expect(changeBetween(two, scene({ a: right, b: left }))).toEqual({
      kind: "structural",
    });
    expect(changeBetween(two, scene({ a: left, b: right }))).toBe("same");
  });
});

describe("a split's tracks", () => {
  const before = scene({ a: whole });
  const after = scene({ a: left, b: right });
  const transition = sceneTransition({
    now: 0,
    change: { kind: "structural" },
    shown: shownOf(before),
    before,
    after,
  });

  it("start at what was seen and end at the layout", () => {
    const first = transition.at(0, 1);
    expect(first.get("a")?.rect).toEqual(rectOf(whole));
    const last = transition.at(PANE_MS.structural, 1);
    expect(last.get("a")).toEqual(restingPlace(left));
    expect(last.get("b")).toEqual(restingPlace(right));
    const middle = transition.at(PANE_MS.structural / 2, 1).get("a")!.rect;
    expect(middle.right).toBeLessThan(rectOf(whole).right);
    expect(middle.right).toBeGreaterThan(rectOf(left).right);
  });

  it("uncover the new pane from the side the split pane's edge leaves last", () => {
    const cover = transition.tracks.get("a")!;
    expect(
      uncoveredBy(rectOf(right), { from: cover.from.rect, to: cover.to.rect }),
    ).toEqual({ top: 0, right: 0, bottom: 0, left: 392 });
  });

  it("a pane nothing was over is not uncovered by an edge", () => {
    expect(
      uncoveredBy(rectOf(right), { from: rectOf(left), to: rectOf(left) }),
    ).toBeUndefined();
  });
});

describe("a zoom's tracks", () => {
  const before = scene({ a: left, b: right });
  const after = scene({ a: whole }, { zoomed: "a" });
  it("grow the zoomed pane from its rectangle and send the other away, fading", () => {
    const transition = sceneTransition({
      now: 0,
      change: { kind: "zoom", zoomIn: true },
      shown: shownOf(before),
      before,
      after,
    });
    expect(transition.end).toBe(PANE_MS.zoom);
    expect(transition.tracks.get("a")?.from.rect).toEqual(rectOf(left));
    expect(transition.tracks.get("a")?.to).toEqual(restingPlace(whole));
    const other = transition.tracks.get("b")!;
    expect(other.role).toBe("gone");
    expect(other.to.opacity).toBe(0);
    expect(other.to.rect.left).toBeGreaterThan(other.from.rect.left);
  });
});

describe("a glance", () => {
  const tops = (entries: [string, string[]][]) => new Map(entries);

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
