import { aPageId, aPaneId, aSplitId, aTabId } from "./ids.testKit.js";
import type { PageId } from "./ids.js";
import {
  aNewPane as t,
  beside,
  pageOfPane,
  paneIdsByTab,
  placeOnScreen,
  splitIn,
  tabEdge,
  tabIn,
  toEdge,
  toTab,
} from "./layout.testKit.js";
import { describe, expect, it } from "vitest";
import { layOut, type LayoutArea, layOutPixels } from "./layoutPlaces.js";
import {
  paneHolding,
  allPanes,
  held,
  paneIds,
  paneShown,
  paneIdsOf,
  placeOfTab,
  type WorkspaceLayout,
} from "./layoutShape.js";
import {
  allowed,
  cover,
  detach,
  divide,
  equalize,
  fixSize,
  focus,
  go,
  joinTab,
  landingPane,
  LayoutRefusal,
  LockedRefusal,
  move,
  moveTab,
  newTab,
  remove,
  renameTab,
  resize,
  rotate,
  selectTab,
  show,
  single,
  split,
  swap,
  swapPartner,
  tabAtPlace,
  uncover,
  unitOf,
  withLockedTab,
  withoutLocked,
  withoutPages,
  zoom,
} from "./layoutTree.js";

const AREA = { cols: 100, rows: 40 };

function where(layout: WorkspaceLayout) {
  return Object.fromEntries(
    layOut(layout, AREA).map((p) => [
      p.id,
      `${String(placeOfTab(layout, p.tabId))}:${String(p.left)},${String(p.top)} ${String(p.width)}x${String(p.height)}`,
    ]),
  );
}

describe("the layout tree", () => {
  it("splits beside a pane, and a split of the same way joins its parent", () => {
    let layout = single(t("a"));
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: true });
    expect(where(layout)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: false });
    expect(layout.tabs[0]!.root).toMatchObject({
      kind: "split",
      axis: "row",
    });
    expect(where(layout)).toEqual({
      a: "0:0,0 33x40",
      b: "0:33,0 34x40",
      c: "0:67,0 33x40",
    });
    expect(layout.tabs[0]!.focusedId).toBe("b");
    layout = split(layout, aPaneId("a"), "down", t("d"), {
      focus: false,
      share: 0.25,
    });
    expect(where(layout)["a"]).toBe("0:0,0 33x30");
    expect(where(layout)["d"]).toBe("0:0,30 33x10");
    layout = split(layout, aPaneId("a"), "left", t("e"), { focus: false });
    expect(where(layout)["e"]).toBe("0:0,0 17x30");
  });

  it("takes a pane out: its sibling takes its pane and the keyboard", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
    });
    layout = split(layout, aPaneId("b"), "down", t("c"), { focus: true });
    const after = remove(layout, aPaneId("c"))!;
    expect(after.tabs[0]!.focusedId).toBe("b");
    expect(where(after)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    expect(remove(single(t("a")), aPaneId("a"))).toBeUndefined();
  });

  it("drops an empty tab and keeps the shown one shown", () => {
    let layout = newTab(newTab(single(t("a")), t("b"), false), t("c"), true);
    expect(placeOnScreen(layout)).toBe(2);
    layout = remove(layout, aPaneId("b"))!;
    expect(layout.tabs.length).toBe(2);
    expect(placeOnScreen(layout)).toBe(1);
    expect(paneIds(layout)).toEqual(["a", "c"]);
  });

  it("goes to the neighbour across the middle of the focused pane", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "down", t("c"), {
      focus: false,
      share: 0.25,
    });
    layout = go(layout, "right", AREA);
    expect(layout.tabs[0]!.focusedId).toBe("b");
    layout = go(layout, "down", AREA);
    expect(layout.tabs[0]!.focusedId).toBe("c");
    layout = go(layout, "left", AREA);
    expect(layout.tabs[0]!.focusedId).toBe("a");
    expect(() => go(layout, "left", AREA)).toThrow(LayoutRefusal);
  });

  it("zooms one pane and gives it back; going is refused while zoomed", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = zoom(layout, aPaneId("b"));
    expect(layout.tabs[0]!.zoomedId).toBe("b");
    expect(layout.tabs[0]!.focusedId).toBe("b");
    expect(() => go(layout, "left", AREA)).toThrow(/ズーム/u);
    layout = zoom(layout, aPaneId("b"));
    expect(layout.tabs[0]!.zoomedId).toBeUndefined();
    expect(() => zoom(single(t("a")), aPaneId("a"))).toThrow(/1 つだけ/u);
    layout = focus(zoom(layout, aPaneId("b")), aPaneId("a"));
    expect(layout.tabs[0]!.zoomedId).toBeUndefined();
  });

  it("sizes a pane in cells, its siblings giving the difference", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "down", t("c"), { focus: false });
    layout = resize(layout, aPaneId("c"), { width: 30, height: 10 }, AREA);
    expect(where(layout)).toEqual({
      a: "0:0,0 70x40",
      b: "0:70,0 30x30",
      c: "0:70,30 30x10",
    });
    expect(() =>
      resize(single(t("a")), aPaneId("a"), { width: 3 }, AREA),
    ).toThrow(/隣のペーンがありません/u);
    expect(where(equalize(layout))["a"]).toBe("0:0,0 50x40");
  });

  it("shares a split out as a border was dragged, and refuses a split that is gone", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "down", t("c"), { focus: false });
    layout = divide(layout, splitIn(layout, 0, [1]), [3, 1]);
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 50x30",
      c: "0:50,30 50x10",
    });
    layout = divide(layout, splitIn(layout, 0), [1, 4]);
    expect(where(layout)["a"]).toBe("0:0,0 20x40");
    expect(() => divide(layout, splitIn(layout, 0), [1, 1, 1])).toThrow(
      LayoutRefusal,
    );
    expect(() => divide(layout, splitIn(layout, 0), [1, 0])).toThrow(
      LayoutRefusal,
    );
    // The split it was drawn from went with the pane that made it one.
    const column = splitIn(layout, 0, [1]);
    const gone = remove(layout, aPaneId("c"))!;
    expect(() => divide(gone, column, [1, 1])).toThrow(LayoutRefusal);
  });

  it("moves a pane to an edge, to a tab of its own and into another tab", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: false });
    const edge = move(layout, aPaneId("a"), toEdge("down"));
    expect(where(edge)["a"]).toBe("0:0,20 100x20");
    const own = move(layout, aPaneId("c"), { kind: "new-tab" });
    expect(own.tabs.length).toBe(2);
    expect(paneIdsByTab(own)).toEqual([["a", "b"], ["c"]]);
    const back = move(own, aPaneId("c"), toTab(own, 0));
    expect(back.tabs.length).toBe(1);
    expect(() => move(single(t("a")), aPaneId("a"), toEdge("left"))).toThrow(
      /1 つだけ/u,
    );
  });

  it("moves a pane beside another, on the side named", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: false });
    // `a | b | c`, and c goes under a.
    const under = move(layout, aPaneId("c"), beside("a", "down"));
    const at = where(under);
    expect(at["a"]?.split(" ")[0]).toBe("0:0,0");
    expect(at["c"]?.startsWith("0:0,")).toBe(true);
    expect(at["c"]).not.toBe(at["a"]);
    expect(at["b"]?.startsWith("0:0,")).toBe(false);
    // From a tab of its own.
    const own = move(layout, aPaneId("c"), { kind: "new-tab" });
    const back = move(own, aPaneId("c"), beside("a", "left"));
    expect(back.tabs.length).toBe(1);
    expect(where(back)["c"]?.split(" ")[0]).toBe("0:0,0");
    expect(() => move(layout, aPaneId("a"), beside("a", "left"))).toThrow(
      /自分自身の隣/u,
    );
  });

  it("a pane moved within its tab changes no focus: the pane that had the keys has them, itself or another", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
    });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: true });
    for (const to of [
      toEdge("down"),
      beside("a", "left"),
      beside("a", "down"),
    ] as const)
      for (const paneId of [aPaneId("c"), aPaneId("b")]) {
        const tab = move(layout, paneId, to).tabs[0]!;
        expect(tab.focusedId).toBe("c");
        expect(tab.previousId).toBe("b");
      }
  });

  it("swaps two panes, in a tab and across tabs; the partner is the next in its split", () => {
    let layout = single(t("a"));
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: false });
    layout = split(layout, aPaneId("b"), "down", t("c"), {
      focus: false,
      share: 0.25,
    });
    const before = where(layout);
    expect(swapPartner(layout, aPaneId("a"))).toBe("b");
    expect(swapPartner(layout, aPaneId("c"))).toBe("b");
    const swapped = swap(layout, aPaneId("a"), aPaneId("c"));
    expect(where(swapped)).toEqual({
      ...before,
      a: before["c"],
      c: before["a"],
    });
    expect(swapped.tabs[0]!.focusedId).toBe("a");
    expect(() => swap(layout, aPaneId("a"), aPaneId("a"))).toThrow(
      LayoutRefusal,
    );
    const two = newTab(layout, t("d"), false);
    const across = swap(two, aPaneId("a"), aPaneId("d"));
    expect(paneIdsOf(across.tabs[0]!.root)).toContain("d");
    expect(across.tabs[0]!.focusedId).toBe("d");
    expect(across.tabs[1]!.root).toMatchObject({ id: "a" });
    expect(placeOnScreen(across)).toBe(0);
    expect(swapPartner(single(t("x")), aPaneId("x"))).toBeUndefined();
  });

  it("rotates the split that holds a pane, the shares staying in pane", () => {
    let layout = single(t("a"));
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: false });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: false });
    layout = resize(layout, aPaneId("a"), { width: 60 }, AREA);
    const order = (one: WorkspaceLayout) =>
      paneIdsOf(one.tabs[0]!.root).join("");
    const on = rotate(layout, aPaneId("a"), false);
    expect(order(on)).toBe("cab");
    expect(where(on)["c"]).toBe(where(layout)["a"]);
    expect(order(rotate(layout, aPaneId("b"), true))).toBe("bca");
    expect(on.tabs[0]!.focusedId).toBe(layout.tabs[0]!.focusedId);
    expect(() => rotate(single(t("x")), aPaneId("x"), false)).toThrow(
      LayoutRefusal,
    );
  });

  it("remembers the pane that had the keyboard before, in its tab", () => {
    let layout = single(t("a"));
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: true });
    expect(layout.tabs[0]!.previousId).toBe("a");
    layout = split(layout, aPaneId("b"), "down", t("c"), { focus: true });
    expect(layout.tabs[0]!.previousId).toBe("b");
    layout = focus(layout, aPaneId("a"));
    expect(layout.tabs[0]!.previousId).toBe("c");
    layout = remove(layout, aPaneId("c"))!;
    expect(layout.tabs[0]!.previousId).toBeUndefined();
  });

  it("selects and moves tabs", () => {
    let layout = newTab(newTab(single(t("a")), t("b"), false), t("c"), false);
    expect(tabAtPlace(layout, { kind: "prev" })).toBe(layout.tabs[2]);
    expect(tabAtPlace(layout, { kind: "next" })).toBe(layout.tabs[1]);
    expect(tabAtPlace(layout, { kind: "place", at: 5 })).toBeUndefined();
    expect(placeOnScreen(selectTab(layout, tabIn(layout, 2)))).toBe(2);
    layout = moveTab(layout, { kind: "place", at: 2 });
    expect(paneIds(layout)).toEqual(["b", "c", "a"]);
    expect(placeOnScreen(layout)).toBe(2);
    expect(() => selectTab(layout, aTabId("gone"))).toThrow(
      /そのタブはもうありません/u,
    );
  });
});

describe("a tab's name", () => {
  it("is kept when a pane of the tab is focused or zoomed", () => {
    let layout = single(t("a"));
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: false });
    layout = renameTab(layout, "named");
    expect(focus(layout, aPaneId("b")).tabs[0]!.name).toBe("named");
    expect(zoom(layout, aPaneId("b")).tabs[0]!.name).toBe("named");
    expect(zoom(zoom(layout, aPaneId("b")), aPaneId("b")).tabs[0]!.name).toBe(
      "named",
    );
  });

  it("is kept when a pane of the tab is split off, closed or moved", () => {
    let layout = renameTab(single(t("a")), "named");
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: false });
    expect(layout.tabs[0]!.name).toBe("named");
    layout = split(layout, aPaneId("b"), "down", t("c"), { focus: false });
    layout = move(layout, aPaneId("c"), toEdge("left"));
    expect(layout.tabs[0]!.name).toBe("named");
    expect(remove(layout, aPaneId("c"))!.tabs[0]!.name).toBe("named");
  });

  it("is the one the person gave, kept, and given back with an empty one", () => {
    let layout = renameTab(single(t("a")), "  build  ");
    expect(layout.tabs[0]!.name).toBe("build");
    layout = renameTab(layout, "");
    expect(layout.tabs[0]!.name).toBeUndefined();
  });
});

describe("a pane covers what it showed with what is opened over it", () => {
  const EDITOR = aPageId("editor");
  const OTHER = aPageId("other-editor");
  const gone = (...ids: PageId[]) => new Set(ids);

  it("puts a page over another in its pane: the keyboard, the zoom and the size stay the pane's", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
    });
    layout = zoom(
      focus(focus(layout, aPaneId("a")), aPaneId("b")),
      aPaneId("b"),
    );
    const over = cover(layout, aPaneId("b"), EDITOR);
    expect(paneIds(over)).toEqual(["a", "b"]);
    expect(over.tabs[0]).toMatchObject({
      focusedId: "b",
      previousId: "a",
      zoomedId: "b",
    });
    expect(where(over)).toEqual(where(layout));
    expect(paneShown(over, aPaneId("b"))).toMatchObject({
      pageId: EDITOR,
      coveredIds: [pageOfPane("b")],
    });
    expect(paneHolding(over, pageOfPane("b"))?.id).toBe("b");
    expect(paneHolding(over, EDITOR)?.id).toBe("b");
  });

  it("shows what it covered again when that ends, with the keyboard; covering nothing, it goes", () => {
    const alone = single(t("a"));
    const back = uncover(cover(alone, aPaneId("a"), EDITOR), aPaneId("a"));
    expect(back).toEqual(alone);
    expect(uncover(back!, aPaneId("a"))).toBeUndefined();
  });

  it("covers more than one, and shows them again in turn", () => {
    let layout = cover(single(t("a")), aPaneId("a"), EDITOR);
    layout = cover(layout, aPaneId("a"), OTHER);
    expect(paneShown(layout, aPaneId("a"))?.coveredIds).toEqual([
      pageOfPane("a"),
      EDITOR,
    ]);
    const once = uncover(layout, aPaneId("a"))!;
    expect(paneShown(once, aPaneId("a"))).toMatchObject({
      pageId: EDITOR,
      coveredIds: [pageOfPane("a")],
    });
  });

  it("drops what ended under a page, which then closes as any other", () => {
    const over = cover(single(t("a")), aPaneId("a"), EDITOR);
    const alone = withoutPages(over, gone(pageOfPane("a")))!;
    expect(held(alone)).toEqual([EDITOR]);
    expect(uncover(alone, aPaneId("a"))).toBeUndefined();
  });

  it("loses the pages that are gone, shown or under another, and shows what they covered", () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("x"), {
      focus: true,
    });
    layout = cover(layout, aPaneId("x"), EDITOR);
    layout = split(layout, aPaneId("a"), "down", t("y"), { focus: false });
    const left = withoutPages(layout, gone(pageOfPane("x"), pageOfPane("y")))!;
    expect(paneIds(left)).toEqual(["a", "x"]);
    expect(held(left)).toEqual([pageOfPane("a"), EDITOR]);
    expect(paneIds(withoutPages(layout, gone(pageOfPane("y"))))).toEqual([
      "a",
      "x",
    ]);
    const over = cover(single(t("a")), aPaneId("a"), EDITOR);
    expect(held(withoutPages(over, gone(EDITOR)))).toEqual([pageOfPane("a")]);
    expect(withoutPages(single(t("x")), gone(pageOfPane("x")))).toBeUndefined();
  });

  it("a sibling split from it stays when what covers is gone", () => {
    let layout = cover(single(t("a")), aPaneId("a"), EDITOR);
    layout = split(layout, aPaneId("a"), "right", t("f"), { focus: true });
    const back = uncover(layout, aPaneId("a"))!;
    expect(held(back)).toEqual([pageOfPane("a"), pageOfPane("f")]);
    expect(back.tabs[0]!.focusedId).toBe("f");
  });

  it("moves whole and removes whole", () => {
    let layout = cover(single(t("a")), aPaneId("a"), EDITOR);
    layout = split(layout, aPaneId("a"), "right", t("b"), { focus: false });
    const moved = move(layout, aPaneId("a"), { kind: "new-tab" });
    expect(paneShown(moved, aPaneId("a"))).toEqual(
      paneShown(layout, aPaneId("a")),
    );
    expect(held(remove(layout, aPaneId("a")))).toEqual([pageOfPane("b")]);
    expect(() =>
      split(layout, aPaneId("b"), "down", t("a"), { focus: false }),
    ).toThrow(/laid out already/u);
  });

  it("detaches what covers: a pane of its own to the right with the keyboard, the pane showing what was under; refused over nothing", () => {
    const over = cover(single(t("a")), aPaneId("a"), EDITOR);
    const apart = detach(over, aPaneId("a"));
    const [under, alone] = allPanes(apart);
    expect(under).toMatchObject({
      id: "a",
      pageId: pageOfPane("a"),
      coveredIds: [],
    });
    expect(alone).toMatchObject({ pageId: EDITOR, coveredIds: [] });
    expect(apart.tabs[0]!.focusedId).toBe(alone!.id);
    expect(() => detach(apart, alone!.id)).toThrow(/何にも重なっていない/u);
  });
});

describe("a locked tab", () => {
  const locked = (): WorkspaceLayout => {
    const two = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    return { ...two, tabs: [{ ...two.tabs[0]!, locked: true }] };
  };

  it("refuses, in a sentence, whatever would change its panes or their arrangement", () => {
    const layout = newTab(locked(), t("o"), false);
    const refused = [
      () => move(layout, aPaneId("a"), toEdge("right")),
      () => move(layout, aPaneId("a"), { kind: "new-tab" }),
      () => move(layout, aPaneId("o"), toTab(layout, 0)),
      () => swap(layout, aPaneId("a"), aPaneId("b")),
      () => rotate(layout, aPaneId("a"), false),
      () => moveTab(layout, { kind: "place", at: 1 }),
      () =>
        moveTab(selectTab(layout, tabIn(layout, 1)), { kind: "place", at: 0 }),
      () => uncover(layout, aPaneId("a")),
      () => show(layout, aPaneId("a"), aPageId("x")),
      () =>
        split(layout, aPaneId("a"), "right", t("c"), {
          focus: false,
          bound: true,
        }),
    ];
    for (const act of refused) {
      expect(act).toThrow(LayoutRefusal);
      expect(act).toThrow(/固定され.+。$/u);
    }
  });

  it("refuses as a locked tab's refusal, which a key answers with the lock mark", () => {
    const layout = newTab(locked(), t("o"), false);
    for (const act of [
      () => move(layout, aPaneId("a"), toEdge("right")),
      () => move(layout, aPaneId("o"), toTab(layout, 0)),
      () => swap(layout, aPaneId("a"), aPaneId("b")),
      () => moveTab(layout, { kind: "place", at: 1 }),
      () => allowed(layout, "add", [aPaneId("a")]),
      () => allowed(layout, "close", [aPaneId("b")]),
    ])
      expect(act).toThrow(LockedRefusal);
    // An ordinary refusal.
    expect(() => move(layout, aPaneId("o"), { kind: "new-tab" })).toThrow(
      LayoutRefusal,
    );
    expect(() => move(layout, aPaneId("o"), { kind: "new-tab" })).not.toThrow(
      LockedRefusal,
    );
    expect(() => allowed(layout, "add", [aPaneId("o")])).not.toThrow();
  });

  it("a pane asked for in it is made in the nearest ordinary tab, or a tab of its own", () => {
    const only = locked();
    const alone = split(only, aPaneId("a"), "down", t("c"), { focus: true });
    expect(alone.tabs[0]).toEqual(only.tabs[0]);
    expect(alone.tabs).toHaveLength(2);
    expect(placeOnScreen(alone)).toBe(1);
    // With ordinary tabs there.
    const more = newTab(newTab(only, t("o"), false), t("p"), false);
    const made = split(more, aPaneId("b"), "right", t("c"), { focus: false });
    expect(placeOnScreen(made)).toBe(0);
    expect(paneIdsByTab(made)).toEqual([["a", "b"], ["o", "c"], ["p"]]);
    expect(landingPane(more, aPaneId("o"))).toBe("o");
    expect(landingPane(only, aPaneId("a"))).toBeUndefined();
    expect(
      placeOnScreen(
        split(more, aPaneId("b"), "right", t("c"), { focus: true }),
      ),
    ).toBe(1);
  });

  it("the tabs beside it are ordinary: made, moved among themselves and closed", () => {
    const more = newTab(newTab(locked(), t("o"), true), t("p"), true);
    expect(
      moveTab(more, { kind: "place", at: 1 }).tabs.map((tab) => tab.focusedId),
    ).toEqual(["a", "p", "o"]);
    expect(remove(more, aPaneId("p"))!.tabs).toHaveLength(2);
  });

  it("is made first, of two panes, what was on screen staying there, and is taken out again", () => {
    const alone = single(t("o"));
    const pair = [t("board"), t("leader")] as const;
    const made = withLockedTab(alone, pair, "Orchestrator");
    expect(placeOnScreen(made)).toBe(1);
    expect(made.tabs[0]).toMatchObject({
      locked: true,
      name: "Orchestrator",
      focusedId: "leader",
    });
    expect(paneIdsByTab(made)).toEqual([["board", "leader"], ["o"]]);
    expect(withLockedTab(undefined, pair, "Orchestrator").tabs).toHaveLength(1);
    expect(withoutLocked(made)).toEqual(alone);
    expect(withoutLocked(locked())).toBeUndefined();
  });

  it("still moves the keyboard, the shares and the zoom, and stays locked", () => {
    const layout = locked();
    expect(focus(layout, aPaneId("b")).tabs[0]!).toMatchObject({
      focusedId: "b",
      locked: true,
    });
    expect(zoom(layout, aPaneId("a")).tabs[0]!).toMatchObject({
      zoomedId: "a",
      locked: true,
    });
    const sized = resize(layout, aPaneId("a"), { width: 30 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "a")!.width).toBe(30);
    expect(sized.tabs[0]!.locked).toBe(true);
  });

  it("lets a page open over a pane and close again, and refuses to detach it", () => {
    const layout = locked();
    const over = cover(layout, aPaneId("a"), aPageId("editor"));
    expect(held(over)).toEqual(["editor", pageOfPane("a"), pageOfPane("b")]);
    expect(over.tabs[0]!.locked).toBe(true);
    expect(() => detach(over, aPaneId("a"))).toThrow(/固定され/u);
    expect(uncover(over, aPaneId("a"))).toEqual(layout);
  });
});

describe("two bound panes", () => {
  // a | (e ‖ p) | z, the pair made from e.
  const bound = (): WorkspaceLayout => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("e"), {
      focus: false,
    });
    layout = split(layout, aPaneId("e"), "right", t("z"), { focus: false });
    return split(layout, aPaneId("e"), "right", t("p"), {
      focus: false,
      bound: true,
    });
  };
  const order = (layout: WorkspaceLayout) =>
    layout.tabs.map((tab) => paneIdsOf(tab.root));

  it("are one unit of exactly two, and no third joins", () => {
    const layout = bound();
    expect(order(layout)).toEqual([["a", "e", "p", "z"]]);
    expect(unitOf(layout, aPaneId("e"))).toEqual(["e", "p"]);
    expect(unitOf(layout, aPaneId("p"))).toEqual(["e", "p"]);
    expect(unitOf(layout, aPaneId("a"))).toEqual(["a"]);
    expect(() =>
      split(layout, aPaneId("p"), "right", t("q"), {
        focus: false,
        bound: true,
      }),
    ).toThrow(/結ばれています/u);
  });

  it("a split asked from a member lands beside the pair, never inside it", () => {
    const layout = split(bound(), aPaneId("e"), "right", t("n"), {
      focus: false,
    });
    expect(order(layout)).toEqual([["a", "e", "p", "n", "z"]]);
    expect(unitOf(layout, aPaneId("e"))).toEqual(["e", "p"]);
    const below = split(bound(), aPaneId("p"), "down", t("n"), {
      focus: false,
    });
    expect(unitOf(below, aPaneId("p"))).toEqual(["e", "p"]);
    expect(unitOf(below, aPaneId("n"))).toEqual(["n"]);
  });

  it("move, swap and rotate as one, their order kept", () => {
    const layout = bound();
    const edge = move(layout, aPaneId("p"), toEdge("left"));
    expect(order(edge)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(edge, aPaneId("e"))).toEqual(["e", "p"]);
    const tabbed = move(layout, aPaneId("e"), { kind: "new-tab" });
    expect(order(tabbed)).toEqual([
      ["a", "z"],
      ["e", "p"],
    ]);
    expect(unitOf(tabbed, aPaneId("p"))).toEqual(["e", "p"]);
    const back = move(tabbed, aPaneId("p"), toTab(tabbed, 0));
    expect(unitOf(back, aPaneId("e"))).toEqual(["e", "p"]);
    expect(back.tabs).toHaveLength(1);
    const swapped = swap(layout, aPaneId("p"), aPaneId("a"));
    expect(order(swapped)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(swapped, aPaneId("p"))).toEqual(["e", "p"]);
    expect(() => swap(layout, aPaneId("e"), aPaneId("p"))).toThrow(
      /入れ替えられません/u,
    );
    const turned = rotate(layout, aPaneId("e"), false);
    expect(order(turned)).toEqual([["z", "a", "e", "p"]]);
    expect(unitOf(turned, aPaneId("e"))).toEqual(["e", "p"]);
    expect(swapPartner(layout, aPaneId("e"))).toBe("z");
  });

  it("the share between the two still moves, and each zooms by itself", () => {
    const layout = bound();
    const sized = resize(layout, aPaneId("p"), { width: 10 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "p")!.width).toBe(10);
    expect(unitOf(sized, aPaneId("p"))).toEqual(["e", "p"]);
    expect(zoom(layout, aPaneId("p")).tabs[0]!.zoomedId).toBe("p");
    expect(
      go(focus(layout, aPaneId("e")), "right", AREA).tabs[0]!.focusedId,
    ).toBe("p");
  });

  it("one left alone is an ordinary pane again", () => {
    const alone = remove(bound(), aPaneId("p"))!;
    expect(order(alone)).toEqual([["a", "e", "z"]]);
    expect(unitOf(alone, aPaneId("e"))).toEqual(["e"]);
  });

  it("the seam between the two is marked bound", () => {
    const { seams } = layOutPixels(
      bound().tabs[0]!,
      { x: 0, y: 0, width: 400, height: 100 },
      1,
    );
    expect(seams.filter((seam) => seam.bound === true)).toHaveLength(1);
  });
});

describe("a pane or a tab goes into another tab", () => {
  /** Tab 1: a | b. Tab 2: c over d. */
  const two = () => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = newTab(layout, t("c"), false);
    return split(layout, aPaneId("c"), "down", t("d"), { focus: false });
  };

  it("a pane goes along a whole edge of another tab", () => {
    const before = two();
    const layout = move(before, aPaneId("a"), tabEdge(before, 1, "left"));
    expect(where(layout)).toEqual({
      b: "0:0,0 100x40",
      a: "1:0,0 50x40",
      c: "1:50,0 50x20",
      d: "1:50,20 50x20",
    });
  });

  it("a pane alone in its tab goes too, and its tab closes", () => {
    let layout = newTab(two(), t("e"), false);
    layout = move(layout, aPaneId("e"), tabEdge(layout, 0, "down"));
    expect(layout.tabs).toHaveLength(2);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "e"]);
    const apart = newTab(single(t("x")), t("y"), false);
    layout = move(apart, aPaneId("x"), tabEdge(apart, 1, "right"));
    expect(layout.tabs.map((tab) => paneIdsOf(tab.root))).toEqual([["y", "x"]]);
  });

  it("a whole tab goes beside a pane, its panes in their order; stacked as that pane is, all are even", () => {
    const before = two();
    const layout = joinTab(before, tabIn(before, 1), beside("b", "down"));
    expect(layout.tabs).toHaveLength(1);
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 50x13",
      c: "0:50,13 50x14",
      d: "0:50,27 50x13",
    });
  });

  it("a whole tab goes along an edge of another, which stays on screen", () => {
    const before = two();
    const layout = joinTab(
      selectTab(before, tabIn(before, 1)),
      tabIn(before, 0),
      tabEdge(before, 1, "up"),
    );
    expect(placeOnScreen(layout)).toBe(0);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "c", "d"]);
  });

  it("refuses a tab into itself, a tab there is not, and a locked one", () => {
    const layout = two();
    const [first, second] = [tabIn(layout, 0), tabIn(layout, 1)];
    expect(() => joinTab(layout, first, beside("a", "left"))).toThrow(
      LayoutRefusal,
    );
    expect(() =>
      joinTab(layout, aTabId("gone"), tabEdge(layout, 0, "left")),
    ).toThrow(LayoutRefusal);
    const locked = {
      ...layout,
      tabs: layout.tabs.map((tab, i) =>
        i === 0 ? { ...tab, locked: true as const } : tab,
      ),
    };
    expect(() => joinTab(locked, first, tabEdge(locked, 1, "left"))).toThrow(
      LockedRefusal,
    );
    expect(() => joinTab(locked, second, beside("a", "left"))).toThrow(
      LockedRefusal,
    );
    expect(() =>
      move(locked, aPaneId("c"), tabEdge(locked, 0, "left")),
    ).toThrow(LockedRefusal);
  });
});

describe("a split: as asked, a narrow one stacked", () => {
  // 120 columns by 40 rows; a split sideways keeps 20 columns.
  const area = { cols: 120, rows: 40, least: { cols: 20 } };
  const term = (n: number) => t(`rsplit${String(n)}`);
  const width = (layout: WorkspaceLayout, id: string, at: LayoutArea = area) =>
    layOut(layout, at).find((one) => one.id === id)!.width;
  const pressed = (times: number, direction: "right" | "down" = "right") => {
    let layout = single(term(0));
    for (let n = 1; n <= times; n += 1)
      layout = split(layout, layout.tabs[0]!.focusedId, direction, term(n), {
        focus: true,
        area,
      });
    return layout;
  };

  it("sideways while every pane of the row keeps the least width, then stacked under the pane, never refused", () => {
    const six = pressed(5);
    expect(layOut(six, area).map((one) => one.width)).toEqual(
      Array.from({ length: 6 }, () => 20),
    );
    // The seventh would leave each 17.
    const seven = pressed(6);
    expect(layOut(seven, area).map((one) => one.width)).toEqual(
      Array.from({ length: 7 }, () => 20),
    );
    // Pressed on and on.
    const panes = layOut(pressed(12), area);
    expect(panes).toHaveLength(13);
    for (const pane of panes) expect(pane.width).toBeGreaterThanOrEqual(20);
    expect(Math.min(...panes.map((one) => one.height))).toBeLessThan(8);
  });

  it("the row that would be too narrow may be another's, inside a pane's column", () => {
    // a | (b | c | d over e): b, c and d have 20 each.
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPaneId("b"), "down", t("e"), { focus: false });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: false });
    layout = split(layout, aPaneId("c"), "right", t("d"), { focus: false });
    const after = split(layout, aPaneId("a"), "right", t("x"), {
      focus: false,
      area,
    });
    expect(width(after, "a")).toBe(60);
    expect(width(after, "x")).toBe(60);
    expect(width(after, "b")).toBe(20);
  });

  it("a split up or down is made as asked, however low its panes", () => {
    expect(layOut(pressed(8, "down"), area)).toHaveLength(9);
    const small = { cols: 30, rows: 4, least: { cols: 20 } };
    const two = split(single(term(0)), aPaneId("rsplit0"), "down", term(1), {
      focus: false,
      area: small,
    });
    expect(layOut(two, small).map((one) => one.height)).toEqual([2, 2]);
  });

  it("a pane too narrow to divide sideways is stacked on, not refused; one that names its size, or moved there, is made as asked", () => {
    const small = { cols: 30, rows: 12, least: { cols: 20 } };
    const made = (share?: number) =>
      split(single(term(0)), aPaneId("rsplit0"), "right", term(1), {
        focus: false,
        area: small,
        ...(share === undefined ? {} : { share }),
      });
    expect(width(made(), "rsplit1", small)).toBe(30);
    expect(width(made(0.5), "rsplit1", small)).toBe(15);
    const moved = move(
      newTab(single(term(0)), term(1), false),
      aPaneId("rsplit1"),
      beside("rsplit0", "right"),
    );
    expect(width(moved, "rsplit1", small)).toBe(15);
  });

  it("an area nobody measured has no minimum", () => {
    const at = { cols: 4, rows: 4 };
    const two = split(single(term(0)), aPaneId("rsplit0"), "right", term(1), {
      focus: false,
      area: at,
    });
    expect(width(two, "rsplit1", at)).toBe(2);
  });
});

describe("a pane that comes into a row or goes out of it leaves the row even", () => {
  const AREA = { cols: 120, rows: 60 };
  const quiet = { focus: false };
  /** Each pane's width and height, as "a40x60 b80x60". */
  const sizes = (layout: WorkspaceLayout) =>
    layOut(layout, AREA)
      .map((one) => `${one.id}${String(one.width)}x${String(one.height)}`)
      .join(" ");
  /** a | b | c. */
  const row = () => {
    const two = split(single(t("a")), aPaneId("a"), "right", t("b"), quiet);
    return split(two, aPaneId("b"), "right", t("c"), quiet);
  };
  const sharedOut = (layout: WorkspaceLayout, to: readonly number[]) =>
    divide(layout, splitIn(layout, 0), to);
  const DRAGGED = "a60x60 b36x60 c24x60";
  /** a | b | c as the person dragged them. */
  const dragged = () => sharedOut(row(), [60, 36, 24]);
  const open = (layout: WorkspaceLayout, id = "x", beside = "a") =>
    split(layout, aPaneId(beside), "right", t(id), quiet);

  it("a page opened beside a pane and closed, again and again, never leaves it smaller", () => {
    let layout = row();
    for (let time = 0; time < 5; time += 1) {
      layout = open(layout);
      expect(sizes(layout)).toBe("a30x60 x30x60 b30x60 c30x60");
      layout = remove(layout, aPaneId("x"))!;
      expect(sizes(layout)).toBe("a40x60 b40x60 c40x60");
    }
  });

  it("changes nothing the other way and nothing inside another split, which counts as one", () => {
    // a | (b over c, b the taller)
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), quiet);
    layout = split(layout, aPaneId("b"), "down", t("c"), {
      focus: false,
      share: 1 / 3,
    });
    expect(sizes(layout)).toBe("a60x60 b60x40 c60x20");
    const wide = open(layout);
    expect(sizes(wide)).toBe("a40x60 x40x60 b40x40 c40x20");
    expect(sizes(remove(wide, aPaneId("x"))!)).toBe(sizes(layout));
    // In the column.
    const tall = split(layout, aPaneId("b"), "down", t("y"), quiet);
    expect(sizes(tall)).toBe("a60x60 b60x20 y60x20 c60x20");
    expect(sizes(remove(tall, aPaneId("y"))!)).toBe(sizes(layout));
  });

  it("gives back the sizes the person dragged once what came is gone, whatever order it goes in", () => {
    expect(sizes(dragged())).toBe(DRAGGED);
    const one = open(dragged());
    expect(sizes(one)).toBe("a30x60 x30x60 b30x60 c30x60");
    expect(sizes(remove(one, aPaneId("x"))!)).toBe(DRAGGED);
    const two = open(one, "y", "c");
    expect(sizes(remove(remove(two, aPaneId("x"))!, aPaneId("y"))!)).toBe(
      DRAGGED,
    );
    expect(sizes(remove(remove(two, aPaneId("y"))!, aPaneId("x"))!)).toBe(
      DRAGGED,
    );
  });

  it("is even where the row is not the one those sizes were for: dragged since, or one of theirs gone", () => {
    const even = "a40x60 b40x60 c40x60";
    const since = sharedOut(open(dragged()), [10, 70, 20, 20]);
    expect(sizes(remove(since, aPaneId("x"))!)).toBe(even);
    const resized = resize(open(dragged()), aPaneId("x"), { width: 60 }, AREA);
    expect(sizes(remove(resized, aPaneId("x"))!)).toBe(even);
    expect(sizes(remove(equalize(open(dragged())), aPaneId("x"))!)).toBe(even);
    // b left, d came.
    let other = remove(open(dragged()), aPaneId("b"))!;
    expect(sizes(other)).toBe("a40x60 x40x60 c40x60");
    other = remove(open(other, "d", "c"), aPaneId("x"))!;
    expect(sizes(other)).toBe("a40x60 c40x60 d40x60");
  });

  it("a dragged row a pane of its own is closed in is even", () => {
    expect(sizes(remove(dragged(), aPaneId("c"))!)).toBe("a60x60 b60x60");
  });

  it("a swap or a rotation is no coming or going: the places keep their sizes, those to give back too", () => {
    expect(sizes(swap(dragged(), aPaneId("a"), aPaneId("c")))).toBe(
      "c60x60 b36x60 a24x60",
    );
    const swapped = swap(open(dragged()), aPaneId("a"), aPaneId("c"));
    expect(sizes(swapped)).toBe("c30x60 x30x60 b30x60 a30x60");
    expect(sizes(remove(swapped, aPaneId("x"))!)).toBe("c60x60 b36x60 a24x60");
    // The one that came is where a size is to be given back.
    const turned = swap(open(dragged()), aPaneId("a"), aPaneId("x"));
    expect(sizes(remove(turned, aPaneId("x"))!)).toBe("a40x60 b40x60 c40x60");
  });

  it("a size asked for is the asker's: taken from the pane it is beside, the others as they were; gone, the row is as before", () => {
    const asked = split(row(), aPaneId("a"), "right", t("x"), {
      focus: false,
      share: 0.25,
    });
    expect(sizes(asked)).toBe("a30x60 x10x60 b40x60 c40x60");
    expect(sizes(remove(asked, aPaneId("x"))!)).toBe("a40x60 b40x60 c40x60");
    const over = split(dragged(), aPaneId("a"), "right", t("x"), {
      focus: false,
      share: 0.5,
    });
    expect(sizes(over)).toBe("a30x60 x30x60 b36x60 c24x60");
    expect(sizes(remove(over, aPaneId("x"))!)).toBe(DRAGGED);
  });

  it("a pane moved is one that goes out there and comes in here", () => {
    const out = move(dragged(), aPaneId("c"), { kind: "new-tab" });
    expect(sizes(out)).toBe("a60x60 b60x60 c120x60");
    // Out of the row, into a column of its own.
    expect(sizes(move(row(), aPaneId("c"), beside("a", "down")))).toBe(
      "a60x30 c60x30 b60x60",
    );
    // Along an edge.
    const into = newTab(row(), t("d"), false);
    expect(sizes(move(into, aPaneId("d"), tabEdge(into, 0, "left")))).toBe(
      "d30x60 a30x60 b30x60 c30x60",
    );
    // A whole tab side by side.
    const tabs = split(into, aPaneId("d"), "right", t("e"), quiet);
    expect(sizes(joinTab(tabs, tabIn(tabs, 1), beside("a", "right")))).toBe(
      "a24x60 d24x60 e24x60 b24x60 c24x60",
    );
  });

  it("a page detached from its pane comes in beside it", () => {
    const over = cover(row(), aPaneId("a"), aPageId("x"));
    const apart = detach(over, aPaneId("a"));
    const { id } = paneHolding(apart, aPageId("x"))!;
    expect(sizes(apart)).toBe(`a30x60 ${id}30x60 b30x60 c30x60`);
  });

  it("a bound pair laid along the row is the two panes it is seen as", () => {
    const pair = split(dragged(), aPaneId("a"), "right", t("p"), {
      focus: false,
      bound: true,
    });
    expect(sizes(pair)).toBe("a30x60 p30x60 b30x60 c30x60");
    expect(sizes(remove(pair, aPaneId("p"))!)).toBe(DRAGGED);
    const even = split(row(), aPaneId("a"), "right", t("p"), {
      focus: false,
      bound: true,
    });
    expect(sizes(swap(even, aPaneId("p"), aPaneId("c")))).toBe(
      "c30x60 b30x60 a30x60 p30x60",
    );
    expect(sizes(equalize(even))).toBe("a30x60 p30x60 b30x60 c30x60");
  });

  it("what is left of a column that goes keeps its width in the row", () => {
    // `a | (p over (x | y))`.
    let layout = split(single(t("a")), aPaneId("a"), "right", t("p"), quiet);
    layout = split(layout, aPaneId("p"), "down", t("x"), quiet);
    layout = split(layout, aPaneId("x"), "right", t("y"), quiet);
    expect(sizes(remove(layout, aPaneId("p"))!)).toBe("a60x60 x30x60 y30x60");
  });
});

describe("a fixed pane keeps its size whatever becomes of the others", () => {
  // Cells of 10 x 20 pixels; a pane not fixed keeps 20 columns at least.
  const area = {
    cols: 120,
    rows: 40,
    least: { cols: 20 },
    cell: { width: 10, height: 20 },
  };
  const tree = t("rtree0001");
  const widths = (layout: WorkspaceLayout, at = area) =>
    Object.fromEntries(layOut(layout, at).map((one) => [one.id, one.width]));
  /** A pane fixed at 30 columns left of a and b, side by side. */
  const three = (): WorkspaceLayout => ({
    activeId: aTabId("tab"),
    tabs: [
      {
        id: aTabId("tab"),
        focusedId: aPaneId("b"),
        root: {
          kind: "split",
          id: aSplitId("row"),
          axis: "row",
          children: [
            // 30 of 120 columns beside the 1 : 1 of a and b.
            {
              node: {
                kind: "pane",
                ...tree,
                coveredIds: [],
                fixed: { width: 300 },
              },
              weight: 2 / 3,
            },
            { node: { kind: "pane", ...t("a"), coveredIds: [] }, weight: 1 },
            { node: { kind: "pane", ...t("b"), coveredIds: [] }, weight: 1 },
          ],
        },
      },
    ],
  });

  it("a fixed pane: panes made, closed, evened and the window resized leave its width", () => {
    let layout = three();
    expect(paneShown(layout, tree.id)?.fixed).toEqual({
      width: 300,
    });
    expect(widths(layout)).toEqual({ [tree.id]: 30, a: 45, b: 45 });
    layout = split(layout, aPaneId("b"), "right", t("c"), { focus: true });
    expect(widths(layout)[tree.id]).toBe(30);
    layout = remove(layout, aPaneId("a"))!;
    layout = remove(layout, aPaneId("c"))!;
    expect(widths(layout)).toEqual({ [tree.id]: 30, b: 90 });
    expect(widths(equalize(layout))[tree.id]).toBe(30);
    expect(widths(layout, { ...area, cols: 200 })).toEqual({
      [tree.id]: 30,
      b: 170,
    });
  });

  it("only a resize of the pane itself changes its size; another's trades with the panes not fixed", () => {
    const layout = three();
    const other = resize(layout, aPaneId("b"), { width: 40 }, area);
    expect(widths(other)).toEqual({ [tree.id]: 30, a: 50, b: 40 });
    const own = resize(layout, tree.id, { width: 20 }, area);
    expect(widths(own)[tree.id]).toBe(20);
    expect(paneShown(own, tree.id)?.fixed).toEqual({
      width: 200,
    });
    // With no pane but fixed ones to trade with.
    const alone = remove(layout, aPaneId("a"))!;
    expect(() => resize(alone, aPaneId("b"), { width: 40 }, area)).toThrow(
      LayoutRefusal,
    );
  });

  it("a border of it dragged sets its size, in pixels", () => {
    const layout = divide(three(), aSplitId("row"), [250, 400, 500]);
    expect(paneShown(layout, tree.id)?.fixed).toEqual({
      width: 250,
    });
    expect(widths(layout)[tree.id]).toBe(25);
  });

  it("a border let go leaves what the drag drew: a pane fixed, too large for the others, or all of them", () => {
    const rect = { x: 0, y: 0, width: 1202, height: 800 };
    const both = (["a", "b"] as const).reduce(
      (layout, id) => fixSize(layout, aPaneId(id), "on", area),
      split(single(t("a")), aPaneId("a"), "right", t("b"), { focus: true }),
    );
    for (const [layout, asked] of [
      [three(), [250, 500, 450]],
      // More than leaves a and b their 240 each.
      [three(), [900, 100, 200]],
      [both, [300, 901]],
    ] as const) {
      const drawn = layOutPixels(layout.tabs[0]!, rect, 1, {
        splitId: splitIn(layout, 0),
        sizes: asked,
      });
      const left = divide(layout, splitIn(layout, 0), drawn.seams[0]!.sizes);
      expect(layOutPixels(left.tabs[0]!, rect, 1)).toEqual(drawn);
    }
  });

  it("fixing and freeing move nothing", () => {
    const two = split(single(t("a")), aPaneId("a"), "right", t("b"), {
      focus: true,
      share: 1 / 3,
    });
    const fixed = fixSize(two, aPaneId("a"), "on", area);
    expect(allPanes(fixed).find((one) => one.id === "a")?.fixed).toEqual({
      width: 800,
      height: 800,
    });
    expect(widths(fixed)).toEqual(widths(two));
    expect(fixSize(fixed, aPaneId("a"), "on", area)).toBe(fixed);
    const freed = fixSize(fixed, aPaneId("a"), "toggle", area);
    expect(
      allPanes(freed).find((one) => one.id === "a")?.fixed,
    ).toBeUndefined();
    expect(widths(freed)).toEqual(widths(two));
    // Half of 120 once a is gone.
    const tree3 = fixSize(three(), tree.id, "off", area);
    expect(widths(tree3)).toEqual({ [tree.id]: 30, a: 45, b: 45 });
    expect(widths(remove(tree3, aPaneId("a"))!)[tree.id]).toBe(60);
  });

  it("the edges: a window too narrow takes from the fixed panes, which come back; all fixed share by weight", () => {
    const layout = three();
    // A window 50 columns wide.
    expect(widths(layout, { ...area, cols: 50 })).toEqual({
      [tree.id]: 10,
      a: 20,
      b: 20,
    });
    expect(widths(layout)[tree.id]).toBe(30);
    // Every child fixed.
    const all = fixSize(
      fixSize(
        split(single(t("a")), aPaneId("a"), "right", t("b"), { focus: true }),
        aPaneId("a"),
        "on",
        area,
      ),
      aPaneId("b"),
      "on",
      { ...area, cols: 100 },
    );
    expect(widths(all)).toEqual({ a: 60, b: 60 });
  });

  it("is placed in pixels by the same rule", () => {
    const layout = three();
    const { panes } = layOutPixels(
      layout.tabs[0]!,
      { x: 0, y: 0, width: 1202, height: 800 },
      1,
    );
    expect(panes.get(tree.id)?.width).toBe(300);
    expect(panes.get(aPaneId("a"))?.width).toBe(450);
  });
});
