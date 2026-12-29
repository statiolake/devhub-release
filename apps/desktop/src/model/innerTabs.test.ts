import { aBrowserTabId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import {
  fitInnerTabs,
  groupColours,
  innerRuns,
  INNER_TAB_GAP,
  INNER_TAB_MIN,
} from "./innerTabs.js";

describe("a row's runs", () => {
  it("puts the tabs in no group first, then each group in the order it was opened", () => {
    const tabs = [
      { id: 1, group: "a" },
      { id: 2, group: undefined },
      { id: 3, group: "b" },
      { id: 4, group: "a" },
    ];
    expect(
      innerRuns(tabs, (tab) => tab.group).map((run) => [
        run.key,
        run.tabs.map((tab) => tab.id),
      ]),
    ).toEqual([
      [undefined, [2]],
      ["a", [1, 4]],
      ["b", [3]],
    ]);
  });
});

describe("a group's colour", () => {
  it("is the lowest no open group has, and does not change while the group lives", () => {
    const first = groupColours(new Map(), ["a", "b", "c"]);
    expect([...first]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    // `a` closes, `d` opens: `b` and `c` keep theirs, `d` takes the freed one.
    const second = groupColours(first, ["b", "c", "d"]);
    expect(second.get("b")).toBe(2);
    expect(second.get("c")).toBe(3);
    expect(second.get("d")).toBe(1);
  });

  it("repeats past six, the least used first", () => {
    const open = ["a", "b", "c", "d", "e", "f", "g"];
    const colours = groupColours(new Map(), open);
    expect(open.slice(0, 6).map((key) => colours.get(key))).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect(colours.get("g")).toBe(1);
  });
});

describe("what a row shows when it runs out", () => {
  const tab = INNER_TAB_MIN + INNER_TAB_GAP;
  const runs = [
    { chip: 0, tabs: [aBrowserTabId(1), aBrowserTabId(2)] },
    { key: "a", chip: 50, tabs: [aBrowserTabId(3), aBrowserTabId(4)] },
    { key: "b", chip: 50, tabs: [aBrowserTabId(5), aBrowserTabId(6)] },
  ];

  it("shows everything while every tab has its least width", () => {
    expect(
      fitInnerTabs(6 * tab + 2 * 56, runs, aBrowserTabId(1), new Set()),
    ).toEqual({
      folded: new Set(),
      hidden: [],
    });
  });

  it("folds the group furthest from the current tab first, never the current one's", () => {
    const narrow = fitInnerTabs(
      6 * tab + 2 * 56 - 1,
      runs,
      aBrowserTabId(1),
      new Set(),
    );
    expect([...narrow.folded]).toEqual(["b"]);
    expect(narrow.hidden).toEqual([]);
    const fromB = fitInnerTabs(
      6 * tab + 2 * 56 - 1,
      runs,
      aBrowserTabId(6),
      new Set(),
    );
    expect([...fromB.folded]).toEqual(["a"]);
  });

  it("takes tabs into the count only after every other group has folded, the current tab last", () => {
    const tight = fitInnerTabs(2 * 56 + tab, runs, aBrowserTabId(1), new Set());
    expect(new Set(tight.folded)).toEqual(new Set(["a", "b"]));
    expect(tight.hidden).toEqual([2]);
  });

  it("keeps a fold the person made", () => {
    const wide = fitInnerTabs(10_000, runs, aBrowserTabId(1), new Set(["a"]));
    expect([...wide.folded]).toEqual(["a"]);
  });
});
