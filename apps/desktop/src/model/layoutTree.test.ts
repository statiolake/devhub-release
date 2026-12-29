import { aPageId, anAgentId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { layOut, type LayoutArea, layOutPixels } from "./layoutPlaces.js";
import { readLayout, layoutWritten } from "./layoutRead.js";
import {
  covered,
  paneHolding,
  allPanes,
  paneShown,
  paneIdsOf,
  panesIn,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { pageHeld, type PageRef } from "./pageKinds.js";
import {
  allowed,
  broadcastReceivers,
  detach,
  divide,
  equalize,
  fixSize,
  focus,
  go,
  joinTab,
  landingPane,
  LayoutRefusal,
  lockedPair,
  LockedRefusal,
  move,
  moveTab,
  newTab,
  pop,
  pushPage,
  receivesBroadcast,
  remove,
  renameTab,
  resize,
  showInView,
  rotate,
  selectTab,
  setBroadcast,
  single,
  split,
  swap,
  swapPartner,
  uncover,
  unitOf,
  withoutLocked,
  withoutPages,
  zoom,
} from "./layoutTree.js";

const AREA = { cols: 100, rows: 40 };

function where(layout: WorkspaceLayout) {
  return Object.fromEntries(
    layOut(layout, AREA).map((p) => [
      p.id,
      `${String(p.tab)}:${String(p.left)},${String(p.top)} ${String(p.width)}x${String(p.height)}`,
    ]),
  );
}

/** A terminal page of this id. */
const t = (id: string) => ({ id: aPageId(id), of: "terminal" as const });

/** The pages of Agents with these ids. */
const agents =
  (...ids: string[]) =>
  (page: PageRef) =>
    page.of === "agent" && ids.includes(String(pageHeld(page)));

describe("the layout tree", () => {
  it("splits beside a pane, and a split of the same way joins its parent", () => {
    let layout = single(t("a"));
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: true });
    expect(where(layout)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: false });
    expect(layout.tabs[0]!.root).toMatchObject({
      kind: "split",
      axis: "row",
    });
    expect(where(layout)).toEqual({
      a: "0:0,0 33x40",
      b: "0:33,0 34x40",
      c: "0:67,0 33x40",
    });
    expect(layout.tabs[0]!.focused).toBe("b");
    layout = split(layout, aPageId("a"), "down", t("d"), {
      focus: false,
      share: 0.25,
    });
    expect(where(layout)["a"]).toBe("0:0,0 33x30");
    expect(where(layout)["d"]).toBe("0:0,30 33x10");
    layout = split(layout, aPageId("a"), "left", t("e"), { focus: false });
    expect(where(layout)["e"]).toBe("0:0,0 17x30");
  });

  it("takes a pane out: its sibling takes its pane and the keyboard", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: true,
    });
    layout = split(layout, aPageId("b"), "down", t("c"), { focus: true });
    const after = remove(layout, aPageId("c"))!;
    expect(after.tabs[0]!.focused).toBe("b");
    expect(where(after)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    expect(remove(single(t("a")), aPageId("a"))).toBeUndefined();
  });

  it("drops an empty tab and keeps the shown one shown", () => {
    let layout = newTab(newTab(single(t("a")), t("b"), false), t("c"), true);
    expect(layout.active).toBe(2);
    layout = remove(layout, aPageId("b"))!;
    expect(layout.tabs.length).toBe(2);
    expect(layout.active).toBe(1);
    expect(panesIn(layout).map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("goes to the neighbour across the middle of the focused pane", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "down", t("c"), {
      focus: false,
      share: 0.25,
    });
    layout = go(layout, "right", AREA);
    expect(layout.tabs[0]!.focused).toBe("b");
    layout = go(layout, "down", AREA);
    expect(layout.tabs[0]!.focused).toBe("c");
    layout = go(layout, "left", AREA);
    expect(layout.tabs[0]!.focused).toBe("a");
    expect(() => go(layout, "left", AREA)).toThrow(LayoutRefusal);
  });

  it("zooms one pane and gives it back; going is refused while zoomed", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = zoom(layout, aPageId("b"));
    expect(layout.tabs[0]!.zoomed).toBe("b");
    expect(layout.tabs[0]!.focused).toBe("b");
    expect(() => go(layout, "left", AREA)).toThrow(/ズーム/u);
    layout = zoom(layout, aPageId("b"));
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
    expect(() => zoom(single(t("a")), aPageId("a"))).toThrow(/1 つだけ/u);
    // Focusing another pane ends the zoom.
    layout = focus(zoom(layout, aPageId("b")), aPageId("a"));
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
  });

  it("sizes a pane in cells, its siblings giving the difference", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "down", t("c"), { focus: false });
    layout = resize(layout, aPageId("c"), { width: 30, height: 10 }, AREA);
    expect(where(layout)).toEqual({
      a: "0:0,0 70x40",
      b: "0:70,0 30x30",
      c: "0:70,30 30x10",
    });
    expect(() =>
      resize(single(t("a")), aPageId("a"), { width: 3 }, AREA),
    ).toThrow(/隣のペーンがありません/u);
    expect(where(equalize(layout))["a"]).toBe("0:0,0 50x40");
  });

  it("shares a split out as a border was dragged, and refuses a stale path", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "down", t("c"), { focus: false });
    layout = divide(layout, 0, [1], [3, 1]);
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 50x30",
      c: "0:50,30 50x10",
    });
    layout = divide(layout, 0, [], [1, 4]);
    expect(where(layout)["a"]).toBe("0:0,0 20x40");
    expect(() => divide(layout, 0, [0], [1, 1])).toThrow(LayoutRefusal);
    expect(() => divide(layout, 0, [], [1, 1, 1])).toThrow(LayoutRefusal);
    expect(() => divide(layout, 0, [], [1, 0])).toThrow(LayoutRefusal);
    expect(() => divide(layout, 1, [], [1, 1])).toThrow(LayoutRefusal);
  });

  it("moves a pane to an edge, to a tab of its own and into another tab", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: false });
    const edge = move(layout, aPageId("a"), "down");
    expect(where(edge)["a"]).toBe("0:0,20 100x20");
    const own = move(layout, aPageId("c"), "new-tab");
    expect(own.tabs.length).toBe(2);
    expect(panesIn(own)).toContainEqual({ id: "c", tab: 1 });
    const back = move(own, aPageId("c"), { tab: 0 });
    expect(back.tabs.length).toBe(1);
    expect(() => move(single(t("a")), aPageId("a"), "left")).toThrow(
      /1 つだけ/u,
    );
  });

  it("moves a pane beside another, on the side named", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: false });
    // a | b | c: c goes under a, and a's column is shared by the two.
    const under = move(layout, aPageId("c"), {
      beside: aPageId("a"),
      side: "down",
    });
    const at = where(under);
    expect(at["a"]?.split(" ")[0]).toBe("0:0,0");
    expect(at["c"]?.startsWith("0:0,")).toBe(true);
    expect(at["c"]).not.toBe(at["a"]);
    expect(at["b"]?.startsWith("0:0,")).toBe(false);
    // From a tab of its own: that tab goes with it.
    const own = move(layout, aPageId("c"), "new-tab");
    const back = move(own, aPageId("c"), {
      beside: aPageId("a"),
      side: "left",
    });
    expect(back.tabs.length).toBe(1);
    expect(where(back)["c"]?.split(" ")[0]).toBe("0:0,0");
    expect(() =>
      move(layout, aPageId("a"), { beside: aPageId("a"), side: "left" }),
    ).toThrow(/自分自身の隣/u);
  });

  it("a pane moved within its tab changes no focus: the pane that had the keys has them, itself or another", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: true,
    });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: true });
    for (const to of [
      "down",
      { beside: aPageId("a"), side: "left" },
      { beside: aPageId("a"), side: "down" },
    ] as const)
      for (const pane of [aPageId("c"), aPageId("b")]) {
        const tab = move(layout, pane, to).tabs[0]!;
        expect(tab.focused).toBe("c");
        expect(tab.previous).toBe("b");
      }
  });

  it("swaps two panes, in a tab and across tabs; the partner is the next in its split", () => {
    let layout = single(t("a"));
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: false });
    layout = split(layout, aPageId("b"), "down", t("c"), {
      focus: false,
      share: 0.25,
    });
    const before = where(layout);
    expect(swapPartner(layout, aPageId("a"))).toBe("b");
    expect(swapPartner(layout, aPageId("c"))).toBe("b");
    const swapped = swap(layout, aPageId("a"), aPageId("c"));
    expect(where(swapped)).toEqual({
      ...before,
      a: before["c"],
      c: before["a"],
    });
    expect(swapped.tabs[0]!.focused).toBe("a");
    expect(() => swap(layout, aPageId("a"), aPageId("a"))).toThrow(
      LayoutRefusal,
    );
    const two = newTab(layout, t("d"), false);
    const across = swap(two, aPageId("a"), aPageId("d"));
    expect(paneIdsOf(across.tabs[0]!.root)).toContain("d");
    expect(across.tabs[0]!.focused).toBe("d");
    expect(across.tabs[1]!.root).toMatchObject({ id: "a" });
    expect(across.active).toBe(0);
    expect(swapPartner(single(t("x")), aPageId("x"))).toBeUndefined();
  });

  it("rotates the split that holds a pane, the shares staying in pane", () => {
    let layout = single(t("a"));
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: false });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: false });
    layout = resize(layout, aPageId("a"), { width: 60 }, AREA);
    const order = (one: WorkspaceLayout) =>
      paneIdsOf(one.tabs[0]!.root).join("");
    const on = rotate(layout, aPageId("a"), false);
    expect(order(on)).toBe("cab");
    expect(where(on)["c"]).toBe(where(layout)["a"]);
    expect(order(rotate(layout, aPageId("b"), true))).toBe("bca");
    expect(on.tabs[0]!.focused).toBe(layout.tabs[0]!.focused);
    expect(() => rotate(single(t("x")), aPageId("x"), false)).toThrow(
      LayoutRefusal,
    );
  });

  it("remembers the pane that had the keyboard before, in its tab", () => {
    let layout = single(t("a"));
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: true });
    expect(layout.tabs[0]!.previous).toBe("a");
    layout = split(layout, aPageId("b"), "down", t("c"), { focus: true });
    expect(layout.tabs[0]!.previous).toBe("b");
    layout = focus(layout, aPageId("a"));
    expect(layout.tabs[0]!.previous).toBe("c");
    layout = remove(layout, aPageId("c"))!;
    expect(layout.tabs[0]!.previous).toBeUndefined();
    expect(
      readLayout(
        JSON.parse(JSON.stringify(layoutWritten(focus(layout, aPageId("b"))))),
      ),
    ).toEqual(focus(layout, aPageId("b")));
  });

  it("selects and moves tabs", () => {
    let layout = newTab(newTab(single(t("a")), t("b"), false), t("c"), false);
    expect(selectTab(layout, "prev").active).toBe(2);
    expect(selectTab(layout, "next").active).toBe(1);
    layout = moveTab(layout, 2);
    expect(panesIn(layout).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(layout.active).toBe(2);
    expect(() => selectTab(layout, 5)).toThrow(/タブ 6 はありません/u);
  });

  it("reads back what it wrote, and refuses what is not a layout", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: true,
    });
    layout = zoom(newTab(layout, t("c"), false), aPageId("a"));
    expect(
      readLayout(JSON.parse(JSON.stringify(layoutWritten(layout)))),
    ).toEqual(layout);
    expect(readLayout({ tabs: [] })).toBeUndefined();
    // The same page twice is no layout.
    expect(
      readLayout({
        tabs: [
          { root: { kind: "pane", id: "a", of: "terminal" }, focused: "a" },
          { root: { kind: "pane", id: "a", of: "terminal" }, focused: "a" },
        ],
        active: 0,
      }),
    ).toBeUndefined();
  });
});

describe("a tab's name", () => {
  it("is kept when a pane of the tab is focused or zoomed (a focus used to drop it)", () => {
    let layout = single(t("a"));
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: false });
    layout = renameTab(layout, "named");
    expect(focus(layout, aPageId("b")).tabs[0]!.name).toBe("named");
    expect(zoom(layout, aPageId("b")).tabs[0]!.name).toBe("named");
    expect(zoom(zoom(layout, aPageId("b")), aPageId("b")).tabs[0]!.name).toBe(
      "named",
    );
  });

  // Seen while adding the tab's broadcast: a split, a close and a move
  // built the tab again from its panes and its name was gone.
  it("is kept when a pane of the tab is split off, closed or moved", () => {
    let layout = renameTab(single(t("a")), "named");
    layout = split(layout, aPageId("a"), "right", t("b"), { focus: false });
    expect(layout.tabs[0]!.name).toBe("named");
    layout = split(layout, aPageId("b"), "down", t("c"), { focus: false });
    layout = move(layout, aPageId("c"), "left");
    expect(layout.tabs[0]!.name).toBe("named");
    expect(remove(layout, aPageId("c"))!.tabs[0]!.name).toBe("named");
  });

  it("is the one the person gave, kept, and given back with an empty one", () => {
    let layout = renameTab(single(t("a")), "  build  ");
    expect(layout.tabs[0]!.name).toBe("build");
    expect(
      readLayout(JSON.parse(JSON.stringify(layoutWritten(layout)))),
    ).toEqual(layout);
    layout = renameTab(layout, "");
    expect(layout.tabs[0]!.name).toBeUndefined();
  });
});

describe("a pane holds a stack and shows its top", () => {
  const editor = (id: string, page: number) => ({
    id: aPageId(id),
    of: "editor" as const,
    page,
  });

  it("puts a window over a terminal in its pane: the keyboard, the zoom and the size stay the pane's", () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: true,
    });
    layout = zoom(
      focus(focus(layout, aPageId("a")), aPageId("b")),
      aPageId("b"),
    );
    const before = where(layout);
    const over = pushPage(layout, aPageId("b"), editor("e", 3));
    expect(panesIn(over).map((one) => one.id)).toEqual(["a", "e"]);
    expect(over.tabs[0]).toMatchObject({
      focused: "e",
      previous: "a",
      zoomed: "e",
    });
    expect(where(over)["e"]).toBe(before["b"]);
    expect(covered(over)).toEqual([{ ref: t("b"), top: "e" }]);
    expect(paneHolding(over, "terminal", "b")).toBe("e");
    expect(paneHolding(over, "editor", 3)).toBe("e");
  });

  it("gives the pane back when its top ends: the terminal is shown again, with the keyboard", () => {
    const over = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    const back = pop(over, aPageId("e"));
    expect(back).toEqual(single(t("a")));
    // A pane with nothing under goes, as a removal.
    expect(pop(back!, aPageId("a"))).toBeUndefined();
  });

  it("stacks more than one, and pops them in turn", () => {
    let layout = pushPage(single(t("a")), aPageId("a"), editor("e1", 3));
    layout = pushPage(layout, aPageId("e1"), editor("e2", 4));
    expect(covered(layout).map((one) => one.ref.id)).toEqual(["a", "e1"]);
    const once = pop(layout, aPageId("e2"))!;
    expect(panesIn(once).map((one) => one.id)).toEqual(["e1"]);
    expect(covered(once).map((one) => one.ref.id)).toEqual(["a"]);
  });

  it("drops what ended under a pane, which then closes as any other", () => {
    const over = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    const alone = uncover(over, aPageId("a"));
    expect(covered(alone)).toEqual([]);
    expect(pop(alone, aPageId("e"))).toBeUndefined();
  });

  it("loses the pages that are gone, shown or under another, and shows what they covered", () => {
    const a = (id: string) => ({ id: aPageId(id), of: "agent" as const });
    let layout = split(single(t("a")), aPageId("a"), "right", a("x"), {
      focus: true,
    });
    layout = pushPage(layout, aPageId("x"), editor("e", 3));
    layout = split(layout, aPageId("a"), "down", a("y"), { focus: false });
    const left = withoutPages(layout, agents("x", "y"))!;
    expect(panesIn(left).map((one) => one.id)).toEqual(["a", "e"]);
    expect(covered(left)).toEqual([]);
    // One that stays is as it was, and so is a page of another kind.
    expect(
      panesIn(withoutPages(layout, agents("y", "a"))!).map((one) => one.id),
    ).toEqual(["a", "e"]);
    // What a page that is gone covered is shown in its place.
    const over = pushPage(single(t("a")), aPageId("a"), a("x"));
    expect(
      panesIn(withoutPages(over, agents("x"))!).map((one) => one.id),
    ).toEqual(["a"]);
    expect(withoutPages(single(a("x")), agents("x"))).toBeUndefined();
  });

  it("a sibling split from the top stays when the top is popped", () => {
    let layout = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    layout = split(layout, aPageId("e"), "right", editor("f", 4), {
      focus: true,
    });
    const back = pop(layout, aPageId("e"))!;
    expect(panesIn(back).map((one) => one.id)).toEqual(["a", "f"]);
    expect(back.tabs[0]!.focused).toBe("f");
  });

  it("moves whole, removes whole, and refuses an id or an owned page that is under a pane", () => {
    let layout = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    layout = split(layout, aPageId("e"), "right", t("b"), { focus: false });
    const moved = move(layout, aPageId("e"), "new-tab");
    expect(covered(moved)).toEqual([{ ref: t("a"), top: "e" }]);
    expect(covered(remove(layout, aPageId("e"))!)).toEqual([]);
    expect(() =>
      split(layout, aPageId("b"), "down", t("a"), { focus: false }),
    ).toThrow(/すでにペーン e の下にあります/u);
    expect(() =>
      split(layout, aPageId("b"), "down", editor("x", 3), { focus: false }),
    ).toThrow(LayoutRefusal);
  });

  it("detaches the top: a pane of its own to the right with the keyboard, the pane showing what was under; refused over nothing", () => {
    const over = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    const apart = detach(over, aPageId("e"));
    expect(panesIn(apart).map((one) => one.id)).toEqual(["a", "e"]);
    expect(covered(apart)).toEqual([]);
    expect(apart.tabs[0]!.focused).toBe("e");
    expect(() => detach(apart, aPageId("e"))).toThrow(/何にも重なっていない/u);
  });

  it("is kept through the state file, and a stack that names a page twice is not a layout", () => {
    const over = pushPage(single(t("a")), aPageId("a"), editor("e", 3));
    expect(readLayout(JSON.parse(JSON.stringify(layoutWritten(over))))).toEqual(
      over,
    );
    const twice = {
      tabs: [
        {
          root: {
            kind: "pane",
            id: "e",
            of: "editor",
            page: 3,
            under: [{ id: "e", of: "terminal" }],
          },
          focused: "e",
        },
      ],
      active: 0,
    };
    expect(readLayout(twice)).toBeUndefined();
  });
});

describe("a locked tab", () => {
  const locked = (): WorkspaceLayout => {
    const two = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    return { ...two, tabs: [{ ...two.tabs[0]!, locked: true }] };
  };

  it("refuses, in a sentence, whatever would change its panes or their arrangement", () => {
    const layout = newTab(locked(), t("o"), false);
    const refused = [
      () => move(layout, aPageId("a"), "right"),
      () => move(layout, aPageId("a"), "new-tab"),
      () => move(layout, aPageId("o"), { tab: 0 }),
      () => swap(layout, aPageId("a"), aPageId("b")),
      () => rotate(layout, aPageId("a"), false),
      () => moveTab(layout, 1),
      () => moveTab({ ...layout, active: 1 }, 0),
      () => pop(layout, aPageId("a")),
      () => showInView(layout, aPageId("a"), "x"),
      () =>
        split(layout, aPageId("a"), "right", t("c"), {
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
      () => move(layout, aPageId("a"), "right"),
      () => move(layout, aPageId("o"), { tab: 0 }),
      () => swap(layout, aPageId("a"), aPageId("b")),
      () => moveTab(layout, 1),
      () => allowed(layout, "add", [aPageId("a")]),
      () => allowed(layout, "close", [aPageId("b")]),
    ])
      expect(act).toThrow(LockedRefusal);
    // An ordinary refusal is not one.
    expect(() => move(layout, aPageId("o"), "new-tab")).toThrow(LayoutRefusal);
    expect(() => move(layout, aPageId("o"), "new-tab")).not.toThrow(
      LockedRefusal,
    );
    expect(() => allowed(layout, "add", [aPageId("o")])).not.toThrow();
  });

  it("a pane asked for in it is made in the nearest ordinary tab, or a tab of its own", () => {
    const alone = split(locked(), aPageId("a"), "down", t("c"), {
      focus: true,
    });
    expect(alone.tabs[0]).toEqual(locked().tabs[0]);
    expect(alone.tabs).toHaveLength(2);
    expect(alone.active).toBe(1);
    // With ordinary tabs there: beside the pane with the keys in the
    // nearest, the screen staying where it is unless the keys were asked.
    const more = newTab(newTab(locked(), t("o"), false), t("p"), false);
    const made = split(more, aPageId("b"), "right", t("c"), { focus: false });
    expect(made.active).toBe(0);
    expect(
      made.tabs.map((tab) =>
        panesIn({ tabs: [tab], active: 0 }).map((one) => one.id),
      ),
    ).toEqual([["a", "b"], ["o", "c"], ["p"]]);
    expect(landingPane(more, aPageId("o"))).toBe("o");
    expect(landingPane(locked(), aPageId("a"))).toBeUndefined();
    expect(
      split(more, aPageId("b"), "right", t("c"), { focus: true }).active,
    ).toBe(1);
  });

  it("the tabs beside it are ordinary: made, moved among themselves and closed", () => {
    const more = newTab(newTab(locked(), t("o"), true), t("p"), true);
    expect(moveTab(more, 1).tabs.map((tab) => tab.focused)).toEqual([
      "a",
      "p",
      "o",
    ]);
    expect(remove(more, aPageId("p"))!.tabs).toHaveLength(2);
  });

  it("is made first, of two pages, and follows the page its pane is for", () => {
    const board: PageRef = { id: aPageId("m1"), of: "board" };
    const none: PageRef = { id: aPageId("m2"), of: "agent" };
    const made = lockedPair(single(t("o")), [board, none]);
    expect(made.active).toBe(1);
    expect(made.tabs[0]).toMatchObject({ locked: true, focused: "m2" });
    expect(allPanes(made).map((one) => [one.id, one.of, one.page])).toEqual([
      ["m1", "board", undefined],
      ["m2", "agent", undefined],
      ["o", "terminal", undefined],
    ]);
    // A pane that shows what it is to show stays, under the id it has.
    expect(lockedPair(made, [{ ...board, id: aPageId("m9") }, none])).toBe(
      made,
    );
    const led = lockedPair(made, [
      board,
      { id: aPageId("m3"), of: "agent", page: anAgentId("a-1") },
    ]);
    // The pane for the leader is a new one in its place, with the keys:
    // a pane's page is never replaced.
    expect(allPanes(led)[1]).toMatchObject({
      id: "m3",
      of: "agent",
      page: anAgentId("a-1"),
    });
    expect(led.tabs[0]!.focused).toBe("m3");
    expect(lockedPair(undefined, [board, none]).tabs).toHaveLength(1);
    expect(withoutLocked(led)).toEqual(single(t("o")));
    expect(withoutLocked(locked())).toBeUndefined();
  });

  it("still moves the keyboard, the shares and the zoom, and reads back locked", () => {
    const layout = locked();
    expect(focus(layout, aPageId("b")).tabs[0]!).toMatchObject({
      focused: "b",
      locked: true,
    });
    expect(zoom(layout, aPageId("a")).tabs[0]!).toMatchObject({
      zoomed: "a",
      locked: true,
    });
    const sized = resize(layout, aPageId("a"), { width: 30 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "a")!.width).toBe(30);
    expect(sized.tabs[0]!.locked).toBe(true);
    expect(
      readLayout(JSON.parse(JSON.stringify(layoutWritten(layout)))),
    ).toEqual(layout);
  });

  it("lets a page open over a pane and close again, and refuses to detach it", () => {
    const over = pushPage(locked(), aPageId("a"), {
      id: aPageId("e"),
      of: "editor",
    });
    expect(panesIn(over).map((one) => one.id)).toEqual(["e", "b"]);
    expect(over.tabs[0]!.locked).toBe(true);
    expect(() => detach(over, aPageId("e"))).toThrow(/固定され/u);
    expect(panesIn(pop(over, aPageId("e"))!).map((one) => one.id)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("two bound panes", () => {
  // a | (e ‖ p) | z, the pair made from e.
  const bound = (): WorkspaceLayout => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("e"), {
      focus: false,
    });
    layout = split(layout, aPageId("e"), "right", t("z"), { focus: false });
    return split(layout, aPageId("e"), "right", t("p"), {
      focus: false,
      bound: true,
    });
  };
  const order = (layout: WorkspaceLayout) =>
    layout.tabs.map((tab) => paneIdsOf(tab.root));

  it("are one unit of exactly two, kept through a save, and no third joins", () => {
    const layout = bound();
    expect(order(layout)).toEqual([["a", "e", "p", "z"]]);
    expect(unitOf(layout, aPageId("e"))).toEqual(["e", "p"]);
    expect(unitOf(layout, aPageId("p"))).toEqual(["e", "p"]);
    expect(unitOf(layout, aPageId("a"))).toEqual(["a"]);
    expect(
      readLayout(JSON.parse(JSON.stringify(layoutWritten(layout)))),
    ).toEqual(layout);
    expect(() =>
      split(layout, aPageId("p"), "right", t("q"), {
        focus: false,
        bound: true,
      }),
    ).toThrow(/結ばれています/u);
  });

  it("a split asked from a member lands beside the pair, never inside it", () => {
    const layout = split(bound(), aPageId("e"), "right", t("n"), {
      focus: false,
    });
    expect(order(layout)).toEqual([["a", "e", "p", "n", "z"]]);
    expect(unitOf(layout, aPageId("e"))).toEqual(["e", "p"]);
    const below = split(bound(), aPageId("p"), "down", t("n"), {
      focus: false,
    });
    expect(unitOf(below, aPageId("p"))).toEqual(["e", "p"]);
    expect(unitOf(below, aPageId("n"))).toEqual(["n"]);
  });

  it("move, swap and rotate as one, their order kept", () => {
    const layout = bound();
    const edge = move(layout, aPageId("p"), "left");
    expect(order(edge)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(edge, aPageId("e"))).toEqual(["e", "p"]);
    const tabbed = move(layout, aPageId("e"), "new-tab");
    expect(order(tabbed)).toEqual([
      ["a", "z"],
      ["e", "p"],
    ]);
    expect(unitOf(tabbed, aPageId("p"))).toEqual(["e", "p"]);
    const back = move(tabbed, aPageId("p"), { tab: 0 });
    expect(unitOf(back, aPageId("e"))).toEqual(["e", "p"]);
    expect(back.tabs).toHaveLength(1);
    const swapped = swap(layout, aPageId("p"), aPageId("a"));
    expect(order(swapped)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(swapped, aPageId("p"))).toEqual(["e", "p"]);
    expect(() => swap(layout, aPageId("e"), aPageId("p"))).toThrow(
      /入れ替えられません/u,
    );
    const turned = rotate(layout, aPageId("e"), false);
    expect(order(turned)).toEqual([["z", "a", "e", "p"]]);
    expect(unitOf(turned, aPageId("e"))).toEqual(["e", "p"]);
    expect(swapPartner(layout, aPageId("e"))).toBe("z");
  });

  it("the share between the two still moves, and each zooms by itself", () => {
    const layout = bound();
    const sized = resize(layout, aPageId("p"), { width: 10 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "p")!.width).toBe(10);
    expect(unitOf(sized, aPageId("p"))).toEqual(["e", "p"]);
    expect(zoom(layout, aPageId("p")).tabs[0]!.zoomed).toBe("p");
    expect(
      go(focus(layout, aPageId("e")), "right", AREA).tabs[0]!.focused,
    ).toBe("p");
  });

  it("one left alone is an ordinary pane again", () => {
    const alone = remove(bound(), aPageId("p"))!;
    expect(order(alone)).toEqual([["a", "e", "z"]]);
    expect(unitOf(alone, aPageId("e"))).toEqual(["e"]);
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

describe("broadcast: a tab's terminals take what is typed in any one of them", () => {
  /** Tab 1: terminals a and b; tab 2: terminal c beside an Editor e. */
  const two = () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = newTab(layout, t("c"), false);
    return split(
      layout,
      aPageId("c"),
      "right",
      { id: aPageId("e"), of: "editor" },
      {
        focus: false,
      },
    );
  };

  it("is off until turned on, per tab, and toggles", () => {
    expect(broadcastReceivers(two())).toEqual([]);
    const on = setBroadcast(two(), 0, "toggle");
    expect(on.tabs.map((tab) => tab.broadcast)).toEqual([true, undefined]);
    expect(broadcastReceivers(on)).toEqual([["a", "b"]]);
    expect(setBroadcast(on, 0, "on")).toBe(on);
    expect(broadcastReceivers(setBroadcast(on, 0, "toggle"))).toEqual([]);
    expect(broadcastReceivers(setBroadcast(on, 0, "off"))).toEqual([]);
  });

  it("only terminals receive: an Editor beside them does not", () => {
    const on = setBroadcast(two(), 1, "on");
    expect(broadcastReceivers(on)).toEqual([["c"]]);
    expect(receivesBroadcast(on, aPageId("c"))).toBe(true);
    expect(receivesBroadcast(on, aPageId("e"))).toBe(false);
    expect(receivesBroadcast(on, aPageId("a"))).toBe(false);
  });

  it("a terminal under another page does not receive, and does again when it is on top", () => {
    const on = setBroadcast(two(), 0, "on");
    const covered_ = pushPage(on, aPageId("b"), {
      id: aPageId("f"),
      of: "editor",
    });
    expect(broadcastReceivers(covered_)).toEqual([["a"]]);
    expect(broadcastReceivers(pop(covered_, aPageId("f"))!)).toEqual([
      ["a", "b"],
    ]);
  });

  it("a zoomed pane changes nothing: every terminal of the tab still receives", () => {
    const on = zoom(setBroadcast(two(), 0, "on"), aPageId("a"));
    expect(broadcastReceivers(on)).toEqual([["a", "b"]]);
  });

  it("a pane that comes or goes joins or leaves; one terminal left, it stays on", () => {
    let on = setBroadcast(two(), 0, "on");
    on = split(on, aPageId("a"), "down", t("d"), { focus: false });
    expect(broadcastReceivers(on)).toEqual([["a", "d", "b"]]);
    on = remove(remove(on, aPageId("d"))!, aPageId("b"))!;
    expect(on.tabs[0]!.broadcast).toBe(true);
    expect(broadcastReceivers(on)).toEqual([["a"]]);
    // Moved into the tab: it receives there; moved out: it does not.
    on = move(on, aPageId("c"), { tab: 0 });
    expect(broadcastReceivers(on)).toEqual([["a", "c"]]);
    on = move(on, aPageId("c"), "new-tab");
    expect(broadcastReceivers(on)).toEqual([["a"]]);
  });

  it("is refused in a tab with no terminal, and for a tab that is not there", () => {
    const editors = single({ id: aPageId("e"), of: "editor" });
    expect(() => setBroadcast(editors, 0, "on")).toThrow(LayoutRefusal);
    expect(() => setBroadcast(editors, 0, "toggle")).toThrow(
      /ターミナルがありません/u,
    );
    expect(() => setBroadcast(editors, 3, "on")).toThrow(
      /タブ 4 はありません/u,
    );
    expect(setBroadcast(editors, 0, "off")).toBe(editors);
  });

  it("is of this run only: a layout read back has it nowhere", () => {
    const on = setBroadcast(two(), 0, "on");
    const read = readLayout(JSON.parse(JSON.stringify(layoutWritten(on))));
    expect(read?.tabs.map((tab) => tab.broadcast)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("a pane or a tab goes into another tab", () => {
  /** Tab 1: a | b. Tab 2: c over d. */
  const two = () => {
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = newTab(layout, t("c"), false);
    return split(layout, aPageId("c"), "down", t("d"), { focus: false });
  };

  it("a pane goes along a whole edge of another tab", () => {
    const layout = move(two(), aPageId("a"), { tab: 1, side: "left" });
    expect(where(layout)).toEqual({
      b: "0:0,0 100x40",
      a: "1:0,0 50x40",
      c: "1:50,0 50x20",
      d: "1:50,20 50x20",
    });
  });

  it("a pane alone in its tab goes too, and its tab closes", () => {
    let layout = newTab(two(), t("e"), false);
    layout = move(layout, aPageId("e"), { tab: 0, side: "down" });
    expect(layout.tabs).toHaveLength(2);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "e"]);
    // The target is found by its pane: the index moved under it.
    layout = move(newTab(single(t("x")), t("y"), false), aPageId("x"), {
      tab: 1,
      side: "right",
    });
    expect(layout.tabs.map((tab) => paneIdsOf(tab.root))).toEqual([["y", "x"]]);
  });

  it("a whole tab goes beside a pane, its panes in their order; stacked as that pane is, all are even", () => {
    const layout = joinTab(two(), 1, { beside: aPageId("b"), side: "down" });
    expect(layout.tabs).toHaveLength(1);
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 50x13",
      c: "0:50,13 50x14",
      d: "0:50,27 50x13",
    });
  });

  it("a whole tab goes along an edge of another, which stays on screen", () => {
    const layout = joinTab(selectTab(two(), 1), 0, { tab: 1, side: "up" });
    expect(layout.active).toBe(0);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "c", "d"]);
  });

  it("refuses a tab into itself, a tab there is not, and a locked one", () => {
    expect(() =>
      joinTab(two(), 0, { beside: aPageId("a"), side: "left" }),
    ).toThrow(LayoutRefusal);
    expect(() => joinTab(two(), 5, { tab: 0, side: "left" })).toThrow(
      LayoutRefusal,
    );
    const locked = {
      ...two(),
      tabs: two().tabs.map((tab, i) =>
        i === 0 ? { ...tab, locked: true as const } : tab,
      ),
    };
    expect(() => joinTab(locked, 0, { tab: 1, side: "left" })).toThrow(
      LockedRefusal,
    );
    expect(() =>
      joinTab(locked, 1, { beside: aPageId("a"), side: "left" }),
    ).toThrow(LockedRefusal);
    expect(() => move(locked, aPageId("c"), { tab: 0, side: "left" })).toThrow(
      LockedRefusal,
    );
  });
});

describe("a split: as asked, a narrow one stacked", () => {
  // 120 columns by 40 rows; a split sideways keeps 20 columns.
  const area = { cols: 120, rows: 40, least: { cols: 20 } };
  const term = (n: number) =>
    ({ id: aPageId(`rsplit${String(n)}`), of: "terminal" }) as const;
  const width = (layout: WorkspaceLayout, id: string, at: LayoutArea = area) =>
    layOut(layout, at).find((one) => one.id === id)!.width;
  /** `key` pressed again and again in the pane with the keys. */
  const pressed = (times: number, direction: "right" | "down" = "right") => {
    let layout = single(term(0));
    for (let n = 1; n <= times; n += 1)
      layout = split(layout, layout.tabs[0]!.focused, direction, term(n), {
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
    // The seventh would leave each 17: it stacks, and no width changes.
    const seven = pressed(6);
    expect(layOut(seven, area).map((one) => one.width)).toEqual(
      Array.from({ length: 7 }, () => 20),
    );
    // Pressed on and on: every one stacks in the pane with the keys, however
    // low the panes come out; none goes to another pane, none is refused.
    const panes = layOut(pressed(12), area);
    expect(panes).toHaveLength(13);
    for (const pane of panes) expect(pane.width).toBeGreaterThanOrEqual(20);
    expect(Math.min(...panes.map((one) => one.height))).toBeLessThan(8);
  });

  it("the row that would be too narrow may be another's, inside a pane's column", () => {
    // a | (b | c | d over e): b, c and d have 20 each.
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: false,
    });
    layout = split(layout, aPageId("b"), "down", t("e"), { focus: false });
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: false });
    layout = split(layout, aPageId("c"), "right", t("d"), { focus: false });
    const after = split(layout, aPageId("a"), "right", t("x"), {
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
    const two = split(single(term(0)), aPageId("rsplit0"), "down", term(1), {
      focus: false,
      area: small,
    });
    expect(layOut(two, small).map((one) => one.height)).toEqual([2, 2]);
  });

  it("a pane too narrow to divide sideways is stacked on, not refused; one that names its size, or moved there, is made as asked", () => {
    const small = { cols: 30, rows: 12, least: { cols: 20 } };
    const made = (share?: number) =>
      split(single(term(0)), aPageId("rsplit0"), "right", term(1), {
        focus: false,
        area: small,
        ...(share === undefined ? {} : { share }),
      });
    expect(width(made(), "rsplit1", small)).toBe(30);
    expect(width(made(0.5), "rsplit1", small)).toBe(15);
    const moved = move(
      newTab(single(term(0)), term(1), false),
      aPageId("rsplit1"),
      {
        beside: aPageId("rsplit0"),
        side: "right",
      },
    );
    expect(width(moved, "rsplit1", small)).toBe(15);
  });

  it("an area nobody measured has no minimum", () => {
    const at = { cols: 4, rows: 4 };
    const two = split(single(term(0)), aPageId("rsplit0"), "right", term(1), {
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
    const two = split(single(t("a")), aPageId("a"), "right", t("b"), quiet);
    return split(two, aPageId("b"), "right", t("c"), quiet);
  };
  const DRAGGED = "a60x60 b36x60 c24x60";
  /** a | b | c as the person dragged them. */
  const dragged = () => divide(row(), 0, [], [60, 36, 24]);
  const open = (layout: WorkspaceLayout, id = "x", beside = "a") =>
    split(layout, aPageId(beside), "right", t(id), quiet);

  it("a page opened beside a pane and closed, again and again, never leaves it smaller", () => {
    let layout = row();
    for (let time = 0; time < 5; time += 1) {
      layout = open(layout);
      expect(sizes(layout)).toBe("a30x60 x30x60 b30x60 c30x60");
      layout = remove(layout, aPageId("x"))!;
      expect(sizes(layout)).toBe("a40x60 b40x60 c40x60");
    }
  });

  it("changes nothing the other way and nothing inside another split, which counts as one", () => {
    // a | (b over c, b the taller)
    let layout = split(single(t("a")), aPageId("a"), "right", t("b"), quiet);
    layout = split(layout, aPageId("b"), "down", t("c"), {
      focus: false,
      share: 1 / 3,
    });
    expect(sizes(layout)).toBe("a60x60 b60x40 c60x20");
    const wide = open(layout);
    expect(sizes(wide)).toBe("a40x60 x40x60 b40x40 c40x20");
    expect(sizes(remove(wide, aPageId("x"))!)).toBe(sizes(layout));
    // In the column: its heights, and no width.
    const tall = split(layout, aPageId("b"), "down", t("y"), quiet);
    expect(sizes(tall)).toBe("a60x60 b60x20 y60x20 c60x20");
    expect(sizes(remove(tall, aPageId("y"))!)).toBe(sizes(layout));
  });

  it("gives back the sizes the person dragged once what came is gone, whatever order it goes in", () => {
    expect(sizes(dragged())).toBe(DRAGGED);
    const one = open(dragged());
    expect(sizes(one)).toBe("a30x60 x30x60 b30x60 c30x60");
    expect(sizes(remove(one, aPageId("x"))!)).toBe(DRAGGED);
    const two = open(one, "y", "c");
    expect(sizes(remove(remove(two, aPageId("x"))!, aPageId("y"))!)).toBe(
      DRAGGED,
    );
    expect(sizes(remove(remove(two, aPageId("y"))!, aPageId("x"))!)).toBe(
      DRAGGED,
    );
    // Over a restart too.
    const read = readLayout(JSON.parse(JSON.stringify(layoutWritten(one))))!;
    expect(sizes(remove(read, aPageId("x"))!)).toBe(DRAGGED);
  });

  it("is even where the row is not the one those sizes were for: dragged since, or one of theirs gone", () => {
    const even = "a40x60 b40x60 c40x60";
    const since = divide(open(dragged()), 0, [], [10, 70, 20, 20]);
    expect(sizes(remove(since, aPageId("x"))!)).toBe(even);
    const resized = resize(open(dragged()), aPageId("x"), { width: 60 }, AREA);
    expect(sizes(remove(resized, aPageId("x"))!)).toBe(even);
    expect(sizes(remove(equalize(open(dragged())), aPageId("x"))!)).toBe(even);
    // b left, d came: not the row that was dragged.
    let other = remove(open(dragged()), aPageId("b"))!;
    expect(sizes(other)).toBe("a40x60 x40x60 c40x60");
    other = remove(open(other, "d", "c"), aPageId("x"))!;
    expect(sizes(other)).toBe("a40x60 c40x60 d40x60");
  });

  it("a dragged row a pane of its own is closed in is even", () => {
    expect(sizes(remove(dragged(), aPageId("c"))!)).toBe("a60x60 b60x60");
  });

  it("a swap or a rotation is no coming or going: the places keep their sizes, those to give back too", () => {
    expect(sizes(swap(dragged(), aPageId("a"), aPageId("c")))).toBe(
      "c60x60 b36x60 a24x60",
    );
    const swapped = swap(open(dragged()), aPageId("a"), aPageId("c"));
    expect(sizes(swapped)).toBe("c30x60 x30x60 b30x60 a30x60");
    expect(sizes(remove(swapped, aPageId("x"))!)).toBe("c60x60 b36x60 a24x60");
    // The one that came is where a size is to be given back: there is no
    // telling whose it is now.
    const turned = swap(open(dragged()), aPageId("a"), aPageId("x"));
    expect(sizes(remove(turned, aPageId("x"))!)).toBe("a40x60 b40x60 c40x60");
  });

  it("a size asked for is the asker's: taken from the pane it is beside, the others as they were; gone, the row is as before", () => {
    const asked = split(row(), aPageId("a"), "right", t("x"), {
      focus: false,
      share: 0.25,
    });
    expect(sizes(asked)).toBe("a30x60 x10x60 b40x60 c40x60");
    expect(sizes(remove(asked, aPageId("x"))!)).toBe("a40x60 b40x60 c40x60");
    const over = split(dragged(), aPageId("a"), "right", t("x"), {
      focus: false,
      share: 0.5,
    });
    expect(sizes(over)).toBe("a30x60 x30x60 b36x60 c24x60");
    expect(sizes(remove(over, aPageId("x"))!)).toBe(DRAGGED);
  });

  it("a pane moved is one that goes out there and comes in here", () => {
    const out = move(dragged(), aPageId("c"), "new-tab");
    expect(sizes(out)).toBe("a60x60 b60x60 c120x60");
    // Under a: out of the row, into a column of its own.
    expect(
      sizes(move(row(), aPageId("c"), { beside: aPageId("a"), side: "down" })),
    ).toBe("a60x30 c60x30 b60x60");
    // Along an edge the panes there go: one more of the row.
    const into = newTab(row(), t("d"), false);
    expect(sizes(move(into, aPageId("d"), { tab: 0, side: "left" }))).toBe(
      "d30x60 a30x60 b30x60 c30x60",
    );
    // A whole tab side by side joins as the panes it is of.
    const tabs = split(into, aPageId("d"), "right", t("e"), quiet);
    expect(
      sizes(joinTab(tabs, 1, { beside: aPageId("a"), side: "right" })),
    ).toBe("a24x60 d24x60 e24x60 b24x60 c24x60");
  });

  it("a page detached from its pane comes in beside it", () => {
    const over = pushPage(row(), aPageId("a"), t("x"));
    expect(sizes(detach(over, aPageId("x")))).toBe(
      "a30x60 x30x60 b30x60 c30x60",
    );
  });

  it("a bound pair laid along the row is the two panes it is seen as", () => {
    const pair = split(dragged(), aPageId("a"), "right", t("p"), {
      focus: false,
      bound: true,
    });
    expect(sizes(pair)).toBe("a30x60 p30x60 b30x60 c30x60");
    expect(sizes(remove(pair, aPageId("p"))!)).toBe(DRAGGED);
    const even = split(row(), aPageId("a"), "right", t("p"), {
      focus: false,
      bound: true,
    });
    expect(sizes(swap(even, aPageId("p"), aPageId("c")))).toBe(
      "c30x60 b30x60 a30x60 p30x60",
    );
    expect(sizes(equalize(even))).toBe("a30x60 p30x60 b30x60 c30x60");
  });

  it("what is left of a column that goes keeps its width in the row", () => {
    // a | (p over (x | y)): p closed, x and y are the row's.
    let layout = split(single(t("a")), aPageId("a"), "right", t("p"), quiet);
    layout = split(layout, aPageId("p"), "down", t("x"), quiet);
    layout = split(layout, aPageId("x"), "right", t("y"), quiet);
    expect(sizes(remove(layout, aPageId("p"))!)).toBe("a60x60 x30x60 y30x60");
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
  const tree = { id: aPageId("rtree0001"), of: "editor" } as const;
  const widths = (layout: WorkspaceLayout, at = area) =>
    Object.fromEntries(layOut(layout, at).map((one) => [one.id, one.width]));
  /** A pane fixed at 30 columns left of a and b, side by side. */
  const three = (): WorkspaceLayout => ({
    active: 0,
    tabs: [
      {
        focused: aPageId("b"),
        root: {
          kind: "split",
          axis: "row",
          children: [
            // 30 of 120 columns beside the 1 : 1 of a and b.
            {
              node: { kind: "pane", ...tree, fixed: { width: 300 } },
              weight: 2 / 3,
            },
            { node: { kind: "pane", ...t("a") }, weight: 1 },
            { node: { kind: "pane", ...t("b") }, weight: 1 },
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
    layout = split(layout, aPageId("b"), "right", t("c"), { focus: true });
    expect(widths(layout)[tree.id]).toBe(30);
    layout = remove(layout, aPageId("a"))!;
    layout = remove(layout, aPageId("c"))!;
    expect(widths(layout)).toEqual({ [tree.id]: 30, b: 90 });
    expect(widths(equalize(layout))[tree.id]).toBe(30);
    expect(widths(layout, { ...area, cols: 200 })).toEqual({
      [tree.id]: 30,
      b: 170,
    });
  });

  it("only a resize of the pane itself changes its size; another's trades with the panes not fixed", () => {
    const layout = three();
    const other = resize(layout, aPageId("b"), { width: 40 }, area);
    expect(widths(other)).toEqual({ [tree.id]: 30, a: 50, b: 40 });
    const own = resize(layout, tree.id, { width: 20 }, area);
    expect(widths(own)[tree.id]).toBe(20);
    expect(paneShown(own, tree.id)?.fixed).toEqual({
      width: 200,
    });
    // With no pane but fixed ones to trade with, a resize is refused.
    const alone = remove(layout, aPageId("a"))!;
    expect(() => resize(alone, aPageId("b"), { width: 40 }, area)).toThrow(
      LayoutRefusal,
    );
  });

  it("a border of it dragged sets its size, in pixels", () => {
    const layout = divide(three(), 0, [], [250, 400, 500]);
    expect(paneShown(layout, tree.id)?.fixed).toEqual({
      width: 250,
    });
    expect(widths(layout)[tree.id]).toBe(25);
  });

  it("a border let go leaves what the drag drew: a pane fixed, too large for the others, or all of them", () => {
    const rect = { x: 0, y: 0, width: 1202, height: 800 };
    const both = (["a", "b"] as const).reduce(
      (layout, id) => fixSize(layout, aPageId(id), "on", area),
      split(single(t("a")), aPageId("a"), "right", t("b"), { focus: true }),
    );
    for (const [layout, asked] of [
      [three(), [250, 500, 450]],
      // More than leaves a and b their 240 each: it is not given it all.
      [three(), [900, 100, 200]],
      [both, [300, 901]],
    ] as const) {
      const drawn = layOutPixels(layout.tabs[0]!, rect, 1, {
        path: "",
        sizes: asked,
      });
      const left = divide(layout, 0, [], drawn.seams[0]!.sizes);
      expect(layOutPixels(left.tabs[0]!, rect, 1)).toEqual(drawn);
    }
  });

  it("fixing and freeing move nothing", () => {
    const two = split(single(t("a")), aPageId("a"), "right", t("b"), {
      focus: true,
      share: 1 / 3,
    });
    const fixed = fixSize(two, aPageId("a"), "on", area);
    expect(allPanes(fixed).find((one) => one.id === "a")?.fixed).toEqual({
      width: 800,
      height: 800,
    });
    expect(widths(fixed)).toEqual(widths(two));
    expect(fixSize(fixed, aPageId("a"), "on", area)).toBe(fixed);
    const freed = fixSize(fixed, aPageId("a"), "toggle", area);
    expect(
      allPanes(freed).find((one) => one.id === "a")?.fixed,
    ).toBeUndefined();
    expect(widths(freed)).toEqual(widths(two));
    // The pane freed keeps its 30 columns, and shares as any other from now
    // on: half of 120 once a is gone.
    const tree3 = fixSize(three(), tree.id, "off", area);
    expect(widths(tree3)).toEqual({ [tree.id]: 30, a: 45, b: 45 });
    expect(widths(remove(tree3, aPageId("a"))!)[tree.id]).toBe(60);
  });

  it("the edges: a window too narrow takes from the fixed panes, which come back; all fixed share by weight", () => {
    const layout = three();
    // 50 columns: a and b keep their 20 each, the fixed pane gives way to 10.
    expect(widths(layout, { ...area, cols: 50 })).toEqual({
      [tree.id]: 10,
      a: 20,
      b: 20,
    });
    expect(widths(layout)[tree.id]).toBe(30);
    // Every child fixed: the weights alone.
    const all = fixSize(
      fixSize(
        split(single(t("a")), aPageId("a"), "right", t("b"), { focus: true }),
        aPageId("a"),
        "on",
        area,
      ),
      aPageId("b"),
      "on",
      { ...area, cols: 100 },
    );
    expect(widths(all)).toEqual({ a: 60, b: 60 });
  });

  it("is placed in pixels by the same rule, and read back from the state file", () => {
    const layout = three();
    const { panes } = layOutPixels(
      layout.tabs[0]!,
      { x: 0, y: 0, width: 1202, height: 800 },
      1,
    );
    expect(panes.get(tree.id)?.width).toBe(300);
    expect(panes.get(aPageId("a"))?.width).toBe(450);
    const back = readLayout(JSON.parse(JSON.stringify(layoutWritten(layout))))!;
    expect(paneShown(back, tree.id)?.fixed).toEqual({
      width: 300,
    });
  });
});
