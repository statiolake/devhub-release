import { aPageId } from "../../model/ids.testKit";
import type { PageId } from "../../model/pageId";
import { describe, expect, it } from "vitest";
import { newTab, single, split } from "../../model/layoutTree";
import {
  edgeDropRect,
  paneDropAt,
  paneDropRect,
  paneDropSays,
  paneDropWords,
  tabDropWords,
} from "./paneDrop";

const boxes = new Map([
  [aPageId("a"), { x: 0, y: 0, width: 300, height: 300 }],
  [aPageId("b"), { x: 308, y: 0, width: 300, height: 300 }],
]);

describe("where a dragged pane lands", () => {
  it("is the nearest half of the pane under the pointer, or all of it in the middle third each way", () => {
    const at = (x: number, y: number) =>
      paneDropAt({ x, y }, boxes, new Set([aPageId("a")]), undefined);
    expect(at(308 + 150, 150)).toEqual({ pane: "b", where: "swap" });
    expect(at(308 + 20, 150)).toEqual({ pane: "b", where: "left" });
    expect(at(308 + 250, 150)).toEqual({ pane: "b", where: "right" });
    expect(at(308 + 150, 40)).toEqual({ pane: "b", where: "up" });
    expect(at(308 + 150, 260)).toEqual({ pane: "b", where: "down" });
  });

  it("is never the dragged pane itself, nor the gap", () => {
    expect(
      paneDropAt({ x: 150, y: 150 }, boxes, new Set([aPageId("a")]), undefined),
    ).toBeUndefined();
    expect(
      paneDropAt({ x: 304, y: 150 }, boxes, new Set([aPageId("a")]), undefined),
    ).toBeUndefined();
  });

  it("is a whole side of the tab within 24 of its outer edge, even over the dragged pane", () => {
    const at = (x: number, y: number) =>
      paneDropAt({ x, y }, boxes, new Set([aPageId("a")]), undefined);
    expect(at(10, 150)).toEqual({ edge: "left" });
    expect(at(600, 150)).toEqual({ edge: "right" });
    expect(at(400, 5)).toEqual({ edge: "up" });
    expect(at(150, 295)).toEqual({ edge: "down" });
    // A tab that holds nothing but what is dragged has no side to go to.
    expect(
      paneDropAt(
        { x: 10, y: 150 },
        boxes,
        new Set([aPageId("a"), aPageId("b")]),
        undefined,
      ),
    ).toBeUndefined();
    expect(paneDropWords(aPageId("a"), { edge: "left" })).toEqual([
      "move",
      "a",
      "left",
    ]);
    // The tab on screen is another: that tab's edge.
    expect(
      paneDropWords(aPageId("a"), { edge: "left" }, { tab: 2, own: false }),
    ).toEqual(["move", "a", "left", "--tab", "3"]);
  });

  it("marks, along the tab's edge, the very place the pane or the tab takes there", () => {
    const body = { x: 0, y: 0, width: 616, height: 308 };
    const t = (id: PageId) => ({ id, of: "terminal" as const });
    // a over b, with c in a tab of its own.
    const two = split(
      single(t(aPageId("a"))),
      aPageId("a"),
      "down",
      t(aPageId("b")),
      { focus: false },
    );
    const layout = newTab(two, t(aPageId("c")), false);
    // The two there are one column: what comes beside them takes half.
    const half = { x: 312, y: 0, width: 304, height: 308 };
    expect(edgeDropRect(layout, { pane: aPageId("c") }, "right", body)).toEqual(
      half,
    );
    expect(edgeDropRect(layout, { tab: 1 }, "right", body)).toEqual(half);
    // Under them it is the third of three.
    expect(edgeDropRect(layout, { pane: aPageId("c") }, "down", body)).toEqual({
      x: 0,
      y: 211,
      width: 616,
      height: 97,
    });
    // One of the two, along the other's side.
    expect(edgeDropRect(layout, { pane: aPageId("a") }, "right", body)).toEqual(
      half,
    );
    // A tab that takes none.
    const locked = {
      ...layout,
      tabs: layout.tabs.map((tab, i) =>
        i === 0 ? { ...tab, locked: true as const } : tab,
      ),
    };
    expect(
      edgeDropRect(locked, { pane: aPageId("c") }, "right", body),
    ).toBeUndefined();
  });

  it("is the page's in the middle, where the page there takes what is dragged, and its sides stay the layout's", () => {
    const asked: string[] = [];
    const at = (x: number, y: number) =>
      paneDropAt(
        { x, y },
        boxes,
        new Set([aPageId("a")]),
        undefined,
        (pane) => {
          asked.push(pane);
          return "page";
        },
      );
    expect(at(308 + 150, 150)).toEqual({ pane: "b", where: "page" });
    expect(at(308 + 20, 150)).toEqual({ pane: "b", where: "left" });
    // Only the middle asks.
    expect(asked).toEqual(["b"]);
    // It is no `pane` command: the page carries it out.
    expect(
      paneDropWords(aPageId("a"), { pane: aPageId("b"), where: "page" }),
    ).toBeUndefined();
    expect(
      tabDropWords(1, { pane: aPageId("b"), where: "page" }),
    ).toBeUndefined();
  });

  it("says in words what letting go does", () => {
    expect(paneDropSays({ pane: aPageId("b"), where: "left" })).toBe(
      "左に並べる",
    );
    expect(paneDropSays({ pane: aPageId("b"), where: "swap" })).toBe(
      "入れ替える",
    );
    expect(paneDropSays({ edge: "down" })).toBe("タブの下端に並べる");
    expect(paneDropSays({ tab: 1 })).toBe("このタブに入れる");
    expect(paneDropSays("new-tab")).toBe("新しいタブにする");
  });

  it("a whole tab never swaps: the middle of a pane is its nearest half", () => {
    const at = (x: number, y: number) =>
      paneDropAt(
        { x, y },
        boxes,
        new Set([aPageId("x")]),
        undefined,
        () => undefined,
      );
    expect(at(140, 150)).toEqual({ pane: "a", where: "left" });
    expect(tabDropWords(1, { pane: aPageId("a"), where: "left" })).toEqual([
      "tab",
      "join",
      "2",
      "left",
      "--of",
      "a",
    ]);
    expect(tabDropWords(1, { edge: "down" })).toEqual([
      "tab",
      "join",
      "2",
      "down",
    ]);
    // The strip is the reorder's.
    expect(tabDropWords(1, { tab: 0 })).toBeUndefined();
    expect(tabDropWords(1, "new-tab")).toBeUndefined();
  });

  it("is the strip's tab or its end while the pointer is on the strip", () => {
    expect(
      paneDropAt({ x: 400, y: 100 }, boxes, new Set([aPageId("a")]), {
        tab: 1,
      }),
    ).toEqual({ tab: 1 });
    expect(
      paneDropAt({ x: 400, y: 100 }, boxes, new Set([aPageId("a")]), "new-tab"),
    ).toBe("new-tab");
  });

  it("is one pane command", () => {
    expect(
      paneDropWords(aPageId("a"), { pane: aPageId("b"), where: "swap" }),
    ).toEqual(["swap", "a", "--with", "b"]);
    expect(
      paneDropWords(aPageId("a"), { pane: aPageId("b"), where: "down" }),
    ).toEqual(["move", "a", "down", "--of", "b"]);
    expect(paneDropWords(aPageId("a"), { tab: 1 })).toEqual([
      "move",
      "a",
      "tab",
      "2",
    ]);
    expect(paneDropWords(aPageId("a"), "new-tab")).toEqual([
      "move",
      "a",
      "new-tab",
    ]);
  });

  it("marks the half it would split, or the whole pane for a swap", () => {
    const box = { x: 308, y: 0, width: 300, height: 300 };
    expect(paneDropRect(box, "right")).toEqual({
      x: 458,
      y: 0,
      width: 150,
      height: 300,
    });
    expect(paneDropRect(box, "swap")).toEqual(box);
  });
});
