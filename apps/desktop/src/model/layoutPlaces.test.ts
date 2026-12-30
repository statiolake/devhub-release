import { aPaneId } from "./ids.testKit.js";
import { aNewPane as t, splitIn } from "./layout.testKit.js";
import { describe, expect, it } from "vitest";
import { layOutPixels } from "./layoutPlaces.js";
import { single, split, zoom } from "./layoutTree.js";

describe("a tab in pixels", () => {
  it("tiles its rectangle exactly, a seam between each two, a drag's sizes over its weights", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
    });
    layout = split(layout, aPaneId("b"), "down", t("c"), {
      focus: true,
    });
    const rect = { x: 10, y: 20, width: 301, height: 100 };
    const { panes, seams } = layOutPixels(layout.tabs[0]!, rect, 1);
    expect(panes.get(aPaneId("a"))).toEqual({
      x: 10,
      y: 20,
      width: 150,
      height: 100,
    });
    expect(panes.get(aPaneId("b"))).toEqual({
      x: 161,
      y: 20,
      width: 150,
      height: 50,
    });
    expect(panes.get(aPaneId("c"))).toEqual({
      x: 161,
      y: 71,
      width: 150,
      height: 49,
    });
    expect(seams.map((one) => [one.splitId, one.index, one.line])).toEqual([
      [splitIn(layout, 0), 0, { x: 160, y: 20, width: 1, height: 100 }],
      [splitIn(layout, 0, [1]), 0, { x: 161, y: 70, width: 150, height: 1 }],
    ]);
    const dragged = layOutPixels(layout.tabs[0]!, rect, 1, {
      splitId: splitIn(layout, 0),
      sizes: [75, 225],
    });
    expect(dragged.panes.get(aPaneId("a"))?.width).toBe(75);
    expect(dragged.seams[0]).toMatchObject({
      sizes: [75, 225],
      line: { x: 85, y: 20, width: 1, height: 100 },
    });
    // Sizes of another split (a pane was closed under the drag).
    expect(
      layOutPixels(layout.tabs[0]!, rect, 1, {
        splitId: splitIn(layout, 0),
        sizes: [75],
      }).panes,
    ).toEqual(panes);
    const zoomed = layOutPixels(zoom(layout, aPaneId("c")).tabs[0]!, rect, 1);
    expect([...zoomed.panes]).toEqual([["c", rect]]);
    expect(zoomed.seams).toEqual([]);
  });
});
