import { aPageId } from "./ids.testKit.js";
import type { PageId } from "./pageId.js";
import { describe, expect, it } from "vitest";
import { layOutPixels } from "./layoutPlaces.js";
import { single, split, zoom } from "./layoutTree.js";

/** A terminal page of this id. */
const t = (id: PageId) => ({ id, of: "terminal" as const });

describe("a tab in pixels", () => {
  it("tiles its rectangle exactly, a seam between each two, a drag's sizes over its weights", () => {
    let layout = split(
      single(t(aPageId("a"))),
      aPageId("a"),
      "right",
      t(aPageId("b")),
      { focus: true },
    );
    layout = split(layout, aPageId("b"), "down", t(aPageId("c")), {
      focus: true,
    });
    const rect = { x: 10, y: 20, width: 301, height: 100 };
    const { panes, seams } = layOutPixels(layout.tabs[0]!, rect, 1);
    expect(panes.get(aPageId("a"))).toEqual({
      x: 10,
      y: 20,
      width: 150,
      height: 100,
    });
    expect(panes.get(aPageId("b"))).toEqual({
      x: 161,
      y: 20,
      width: 150,
      height: 50,
    });
    expect(panes.get(aPageId("c"))).toEqual({
      x: 161,
      y: 71,
      width: 150,
      height: 49,
    });
    expect(seams.map((one) => [one.path, one.index, one.line])).toEqual([
      [[], 0, { x: 160, y: 20, width: 1, height: 100 }],
      [[1], 0, { x: 161, y: 70, width: 150, height: 1 }],
    ]);
    const dragged = layOutPixels(layout.tabs[0]!, rect, 1, {
      path: "",
      sizes: [75, 225],
    });
    expect(dragged.panes.get(aPageId("a"))?.width).toBe(75);
    expect(dragged.seams[0]).toMatchObject({
      sizes: [75, 225],
      line: { x: 85, y: 20, width: 1, height: 100 },
    });
    // Sizes of another split (a pane was closed under the drag) draw nothing.
    expect(
      layOutPixels(layout.tabs[0]!, rect, 1, { path: "", sizes: [75] }).panes,
    ).toEqual(panes);
    // Zoomed: the pane is the whole rectangle, no seam.
    const zoomed = layOutPixels(zoom(layout, aPageId("c")).tabs[0]!, rect, 1);
    expect([...zoomed.panes]).toEqual([["c", rect]]);
    expect(zoomed.seams).toEqual([]);
  });
});
