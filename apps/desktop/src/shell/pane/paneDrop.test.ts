import { aPaneId } from "../../model/ids.testKit";
import { aNewPane as t, tabIn } from "../../model/layout.testKit";
import { describe, expect, it } from "vitest";
import type { TabId } from "../../model/ids";
import type { LayoutDirection } from "../../model/layoutPlaces";
import { newTab, selectTab, single, split } from "../../model/layoutTree";
import {
  edgeDropRect,
  paneDropAt,
  paneDropRect,
  paneDropSays,
  paneDropWords,
  tabDropWords,
  type PaneDropWhere,
} from "./paneDrop";

const boxes = new Map([
  [aPaneId("a"), { x: 0, y: 0, width: 300, height: 300 }],
  [aPaneId("b"), { x: 308, y: 0, width: 300, height: 300 }],
]);

/** a beside b on screen, then c and d in tabs of their own. */
const LAYOUT = newTab(
  newTab(
    split(single(t("a")), aPaneId("a"), "right", t("b"), { focus: false }),
    t("c"),
    false,
  ),
  t("d"),
  false,
);
const SECOND = tabIn(LAYOUT, 1);

const on = (pane: string, where: PaneDropWhere) =>
  ({ kind: "pane", paneId: aPaneId(pane), where }) as const;
const along = (side: LayoutDirection) => ({ kind: "edge", side }) as const;
const inTab = (tabId: TabId) => ({ kind: "tab", tabId }) as const;
const NEW_TAB = { kind: "new-tab" } as const;
const thePane = (pane: string) =>
  ({ kind: "pane", paneId: aPaneId(pane) }) as const;

describe("where a dragged pane lands", () => {
  it("is the nearest half of the pane under the pointer, or all of it in the middle third each way", () => {
    const at = (x: number, y: number) =>
      paneDropAt({ x, y }, boxes, new Set([aPaneId("a")]), undefined);
    expect(at(308 + 150, 150)).toEqual(on("b", "swap"));
    expect(at(308 + 20, 150)).toEqual(on("b", "left"));
    expect(at(308 + 250, 150)).toEqual(on("b", "right"));
    expect(at(308 + 150, 40)).toEqual(on("b", "up"));
    expect(at(308 + 150, 260)).toEqual(on("b", "down"));
  });

  it("is never the dragged pane itself, nor the gap", () => {
    expect(
      paneDropAt({ x: 150, y: 150 }, boxes, new Set([aPaneId("a")]), undefined),
    ).toBeUndefined();
    expect(
      paneDropAt({ x: 304, y: 150 }, boxes, new Set([aPaneId("a")]), undefined),
    ).toBeUndefined();
  });

  it("is a whole side of the tab within 24 of its outer edge, even over the dragged pane", () => {
    const at = (x: number, y: number) =>
      paneDropAt({ x, y }, boxes, new Set([aPaneId("a")]), undefined);
    expect(at(10, 150)).toEqual(along("left"));
    expect(at(600, 150)).toEqual(along("right"));
    expect(at(400, 5)).toEqual(along("up"));
    expect(at(150, 295)).toEqual(along("down"));
    // A tab that holds nothing but what is dragged has no side to go to.
    expect(
      paneDropAt(
        { x: 10, y: 150 },
        boxes,
        new Set([aPaneId("a"), aPaneId("b")]),
        undefined,
      ),
    ).toBeUndefined();
    expect(paneDropWords(LAYOUT, aPaneId("a"), along("left"))).toEqual([
      "move",
      "a",
      "left",
    ]);
    // The tab on screen is another: that tab's edge.
    expect(
      paneDropWords(
        selectTab(LAYOUT, tabIn(LAYOUT, 2)),
        aPaneId("a"),
        along("left"),
      ),
    ).toEqual(["move", "a", "left", "--tab", "3"]);
  });

  it("marks, along the tab's edge, the very place the pane or the tab takes there", () => {
    const body = { x: 0, y: 0, width: 616, height: 308 };
    // a over b, with c in a tab of its own.
    const two = split(single(t("a")), aPaneId("a"), "down", t("b"), {
      focus: false,
    });
    const layout = newTab(two, t("c"), false);
    // The two there are one column: what comes beside them takes half.
    const half = { x: 312, y: 0, width: 304, height: 308 };
    expect(edgeDropRect(layout, thePane("c"), "right", body)).toEqual(half);
    expect(
      edgeDropRect(layout, inTab(tabIn(layout, 1)), "right", body),
    ).toEqual(half);
    // Under them it is the third of three.
    expect(edgeDropRect(layout, thePane("c"), "down", body)).toEqual({
      x: 0,
      y: 211,
      width: 616,
      height: 97,
    });
    // One of the two, along the other's side.
    expect(edgeDropRect(layout, thePane("a"), "right", body)).toEqual(half);
    // A tab that takes none.
    const locked = {
      ...layout,
      tabs: layout.tabs.map((tab, i) =>
        i === 0 ? { ...tab, locked: true as const } : tab,
      ),
    };
    expect(edgeDropRect(locked, thePane("c"), "right", body)).toBeUndefined();
  });

  it("on a page is no `pane` command: the page carries it out", () => {
    expect(
      paneDropWords(LAYOUT, aPaneId("a"), on("b", "page")),
    ).toBeUndefined();
    expect(tabDropWords(LAYOUT, SECOND, on("b", "page"))).toBeUndefined();
  });

  it("says in words what letting go does", () => {
    expect(paneDropSays(on("b", "left"))).toBe("左に並べる");
    expect(paneDropSays(on("b", "swap"))).toBe("入れ替える");
    expect(paneDropSays(along("down"))).toBe("タブの下端に並べる");
    expect(paneDropSays(inTab(SECOND))).toBe("このタブに入れる");
    expect(paneDropSays(NEW_TAB)).toBe("新しいタブにする");
  });

  it("a whole tab never swaps: the middle of a pane is its nearest half", () => {
    const at = (x: number, y: number) =>
      paneDropAt({ x, y }, boxes, new Set([aPaneId("x")]), undefined, false);
    expect(at(140, 150)).toEqual(on("a", "left"));
    expect(tabDropWords(LAYOUT, SECOND, on("a", "left"))).toEqual([
      "tab",
      "join",
      "2",
      "left",
      "--of",
      "a",
    ]);
    expect(tabDropWords(LAYOUT, SECOND, along("down"))).toEqual([
      "tab",
      "join",
      "2",
      "down",
    ]);
    // The strip is the reorder's.
    expect(
      tabDropWords(LAYOUT, SECOND, inTab(tabIn(LAYOUT, 0))),
    ).toBeUndefined();
    expect(tabDropWords(LAYOUT, SECOND, NEW_TAB)).toBeUndefined();
  });

  it("is the strip's tab or its end while the pointer is on the strip", () => {
    expect(
      paneDropAt(
        { x: 400, y: 100 },
        boxes,
        new Set([aPaneId("a")]),
        inTab(SECOND),
      ),
    ).toEqual(inTab(SECOND));
    expect(
      paneDropAt({ x: 400, y: 100 }, boxes, new Set([aPaneId("a")]), NEW_TAB),
    ).toEqual(NEW_TAB);
  });

  it("is one pane command", () => {
    expect(paneDropWords(LAYOUT, aPaneId("a"), on("b", "swap"))).toEqual([
      "swap",
      "a",
      "--with",
      "b",
    ]);
    expect(paneDropWords(LAYOUT, aPaneId("a"), on("b", "down"))).toEqual([
      "move",
      "a",
      "down",
      "--of",
      "b",
    ]);
    expect(paneDropWords(LAYOUT, aPaneId("a"), inTab(SECOND))).toEqual([
      "move",
      "a",
      "tab",
      "2",
    ]);
    expect(paneDropWords(LAYOUT, aPaneId("a"), NEW_TAB)).toEqual([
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
