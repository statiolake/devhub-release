import { describe, expect, it } from "vitest";
import {
  covered,
  detach,
  holderOf,
  pop,
  push,
  uncover,
  divide,
  equalize,
  focus,
  go,
  LayoutRefusal,
  LockedRefusal,
  allowed,
  leaves,
  landing,
  lockedPair,
  withoutLocked,
  move,
  joinTab,
  moveTab,
  newTab,
  layOut,
  readLayout,
  remove,
  renameTab,
  renderings,
  retarget,
  panesShowing,
  layOutPixels,
  OWNED,
  resize,
  panesIn,
  paneIdsOf,
  rotate,
  swap,
  swapPartner,
  selectTab,
  single,
  split,
  takeRendering,
  unitOf,
  zoom,
  broadcastReceivers,
  receivesBroadcast,
  setBroadcast,
  type WorkspaceLayout,
  splitPlace,
  edgeSplit,
  fixSize,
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
const t = (id: string) => ({ id, of: "terminal" as const });

describe("the layout tree", () => {
  it("splits beside a pane, and a split of the same way joins its parent", () => {
    let layout = single(t("a"));
    layout = split(layout, "a", "right", t("b"), { focus: true });
    expect(where(layout)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    layout = split(layout, "b", "right", t("c"), { focus: false });
    expect(layout.tabs[0]!.root).toMatchObject({
      kind: "split",
      axis: "row",
    });
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 25x40",
      c: "0:75,0 25x40",
    });
    expect(layout.tabs[0]!.focused).toBe("b");
    layout = split(layout, "a", "down", t("d"), { focus: false, share: 0.25 });
    expect(where(layout)["a"]).toBe("0:0,0 50x30");
    expect(where(layout)["d"]).toBe("0:0,30 50x10");
    layout = split(layout, "a", "left", t("e"), { focus: false });
    expect(where(layout)["e"]).toBe("0:0,0 25x30");
  });

  it("takes a pane out: its sibling takes its pane and the keyboard", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: true });
    layout = split(layout, "b", "down", t("c"), { focus: true });
    const after = remove(layout, "c")!;
    expect(after.tabs[0]!.focused).toBe("b");
    expect(where(after)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    expect(remove(single(t("a")), "a")).toBeUndefined();
  });

  it("drops an empty tab and keeps the shown one shown", () => {
    let layout = newTab(newTab(single(t("a")), t("b"), false), t("c"), true);
    expect(layout.active).toBe(2);
    layout = remove(layout, "b")!;
    expect(layout.tabs.length).toBe(2);
    expect(layout.active).toBe(1);
    expect(panesIn(layout).map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("goes to the neighbour across the middle of the focused pane", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "down", t("c"), { focus: false, share: 0.25 });
    layout = go(layout, "right", AREA);
    expect(layout.tabs[0]!.focused).toBe("b");
    layout = go(layout, "down", AREA);
    expect(layout.tabs[0]!.focused).toBe("c");
    layout = go(layout, "left", AREA);
    expect(layout.tabs[0]!.focused).toBe("a");
    expect(() => go(layout, "left", AREA)).toThrow(LayoutRefusal);
  });

  it("zooms one pane and gives it back; going is refused while zoomed", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = zoom(layout, "b");
    expect(layout.tabs[0]!.zoomed).toBe("b");
    expect(layout.tabs[0]!.focused).toBe("b");
    expect(() => go(layout, "left", AREA)).toThrow(/ズーム/u);
    layout = zoom(layout, "b");
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
    expect(() => zoom(single(t("a")), "a")).toThrow(/1 つだけ/u);
    // Focusing another pane ends the zoom.
    layout = focus(zoom(layout, "b"), "a");
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
  });

  it("sizes a pane in cells, its siblings giving the difference", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "down", t("c"), { focus: false });
    layout = resize(layout, "c", { width: 30, height: 10 }, AREA);
    expect(where(layout)).toEqual({
      a: "0:0,0 70x40",
      b: "0:70,0 30x30",
      c: "0:70,30 30x10",
    });
    expect(() => resize(single(t("a")), "a", { width: 3 }, AREA)).toThrow(
      /隣のペーンがありません/u,
    );
    expect(where(equalize(layout))["a"]).toBe("0:0,0 50x40");
  });

  it("shares a split out as a border was dragged, and refuses a stale path", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "down", t("c"), { focus: false });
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
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "right", t("c"), { focus: false });
    const edge = move(layout, "a", "down");
    expect(where(edge)["a"]).toBe("0:0,27 100x13");
    const own = move(layout, "c", "new-tab");
    expect(own.tabs.length).toBe(2);
    expect(panesIn(own)).toContainEqual({ id: "c", tab: 1 });
    const back = move(own, "c", { tab: 0 });
    expect(back.tabs.length).toBe(1);
    expect(() => move(single(t("a")), "a", "left")).toThrow(/1 つだけ/u);
  });

  it("moves a pane beside another, on the side named: that pane's place is split", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "right", t("c"), { focus: false });
    // a | b | c: c goes under a, and a's column is shared by the two.
    const under = move(layout, "c", { beside: "a", side: "down" });
    const at = where(under);
    expect(at["a"]?.split(" ")[0]).toBe("0:0,0");
    expect(at["c"]?.startsWith("0:0,")).toBe(true);
    expect(at["c"]).not.toBe(at["a"]);
    expect(at["b"]?.startsWith("0:0,")).toBe(false);
    // From a tab of its own: that tab goes with it.
    const own = move(layout, "c", "new-tab");
    const back = move(own, "c", { beside: "a", side: "left" });
    expect(back.tabs.length).toBe(1);
    expect(where(back)["c"]?.split(" ")[0]).toBe("0:0,0");
    expect(() => move(layout, "a", { beside: "a", side: "left" })).toThrow(
      /自分自身の隣/u,
    );
  });

  it("swaps two panes, in a tab and across tabs; the partner is the next in its split", () => {
    let layout = single(t("a"));
    layout = split(layout, "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "down", t("c"), { focus: false, share: 0.25 });
    const before = where(layout);
    expect(swapPartner(layout, "a")).toBe("b");
    expect(swapPartner(layout, "c")).toBe("b");
    const swapped = swap(layout, "a", "c");
    expect(where(swapped)).toEqual({
      ...before,
      a: before["c"],
      c: before["a"],
    });
    expect(swapped.tabs[0]!.focused).toBe("a");
    expect(() => swap(layout, "a", "a")).toThrow(LayoutRefusal);
    const two = newTab(layout, t("d"), false);
    const across = swap(two, "a", "d");
    expect(paneIdsOf(across.tabs[0]!.root)).toContain("d");
    expect(across.tabs[0]!.focused).toBe("d");
    expect(across.tabs[1]!.root).toMatchObject({ id: "a" });
    expect(across.active).toBe(0);
    expect(swapPartner(single(t("x")), "x")).toBeUndefined();
  });

  it("rotates the split that holds a pane, the shares staying in pane", () => {
    let layout = single(t("a"));
    layout = split(layout, "a", "right", t("b"), { focus: false });
    layout = split(layout, "b", "right", t("c"), { focus: false });
    layout = resize(layout, "a", { width: 60 }, AREA);
    const order = (one: WorkspaceLayout) =>
      paneIdsOf(one.tabs[0]!.root).join("");
    const on = rotate(layout, "a", false);
    expect(order(on)).toBe("cab");
    expect(where(on)["c"]).toBe(where(layout)["a"]);
    expect(order(rotate(layout, "b", true))).toBe("bca");
    expect(on.tabs[0]!.focused).toBe(layout.tabs[0]!.focused);
    expect(() => rotate(single(t("x")), "x", false)).toThrow(LayoutRefusal);
  });

  it("remembers the pane that had the keyboard before, in its tab", () => {
    let layout = single(t("a"));
    layout = split(layout, "a", "right", t("b"), { focus: true });
    expect(layout.tabs[0]!.previous).toBe("a");
    layout = split(layout, "b", "down", t("c"), { focus: true });
    expect(layout.tabs[0]!.previous).toBe("b");
    layout = focus(layout, "a");
    expect(layout.tabs[0]!.previous).toBe("c");
    layout = remove(layout, "c")!;
    expect(layout.tabs[0]!.previous).toBeUndefined();
    expect(readLayout(JSON.parse(JSON.stringify(focus(layout, "b"))))).toEqual(
      focus(layout, "b"),
    );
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
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: true });
    layout = zoom(newTab(layout, t("c"), false), "a");
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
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

describe("a page's one live rendering", () => {
  const page = (id: string, page: string) => ({
    id,
    of: "browser" as const,
    page,
  });

  it("is at the pane given it last: a new pane of a page shown takes it; the others are placeholders saying where it is", () => {
    let layout = single(page("a", "tab1"));
    layout = split(layout, "a", "right", page("b", "tab1"), { focus: true });
    layout = newTab(layout, page("c", "tab1"), true);
    expect([...renderings(layout)]).toEqual([
      ["a", { kind: "dimmed", at: "c" }],
      ["b", { kind: "dimmed", at: "c" }],
      ["c", { kind: "live" }],
    ]);
    // The newest pane closes: the rendering returns to the one before.
    layout = remove(layout, "c")!;
    expect(renderings(layout).get("b")).toEqual({ kind: "live" });
    expect(renderings(layout).get("a")).toEqual({ kind: "dimmed", at: "b" });
    // A placeholder taken back is given it last.
    layout = takeRendering(layout, "a");
    expect(renderings(layout).get("a")).toEqual({ kind: "live" });
    expect(renderings(layout).get("b")).toEqual({ kind: "dimmed", at: "a" });
    expect(panesShowing(layout, "browser", "tab1")).toEqual(["a", "b"]);
  });

  it("only the panes of the tab on screen compete for it: the tab that comes on screen draws it, whoever was given it last", () => {
    let layout = single(page("a", "tab1"));
    layout = newTab(layout, page("b", "tab1"), true);
    expect(renderings(layout).get("b")).toEqual({ kind: "live" });
    // Back on the first tab: its pane draws it, with nothing taken back.
    layout = selectTab(layout, 0);
    expect([...renderings(layout)]).toEqual([
      ["a", { kind: "live" }],
      ["b", { kind: "dimmed", at: "a" }],
    ]);
    // Two panes of it in the tab on screen: the one given it last, the
    // other dimmed; the last closing returns it to the one remaining.
    layout = split(layout, "a", "right", page("c", "tab1"), { focus: true });
    expect(renderings(layout).get("a")).toEqual({ kind: "dimmed", at: "c" });
    layout = remove(layout, "c")!;
    expect(renderings(layout).get("a")).toEqual({ kind: "live" });
  });

  it("a view shows another page of its kind and draws it; no other pane's page is ever replaced", () => {
    let layout = split(
      single(page("a", "tab1")),
      "a",
      "right",
      page("b", "tab2"),
      {
        focus: false,
      },
    );
    layout = retarget(layout, "a", "tab2");
    expect(panesShowing(layout, "browser", "tab2")).toEqual(["a", "b"]);
    expect(panesShowing(layout, "browser", "tab1")).toEqual([]);
    expect(renderings(layout).get("a")).toEqual({ kind: "live" });
    expect(renderings(layout).get("b")).toEqual({ kind: "dimmed", at: "a" });
    expect(layout.tabs[0]!.focused).toBe("a");
    expect(() => retarget(single(t("x")), "x", "y")).toThrow(/替えられません/u);
    // A shared page that is not a view keeps its page too.
    for (const of of ["page", "group", "board"] as const)
      expect(() =>
        retarget(single({ id: "s", of, page: "one" }), "s", "two"),
      ).toThrow(/替えられません/u);
  });

  it("is one per kind's page: two kinds' pages of one name are two pages", () => {
    const layout = split(
      single(page("a", "x")),
      "a",
      "right",
      { id: "b", of: "page", page: "x" },
      { focus: true },
    );
    expect([...renderings(layout).values()]).toEqual([
      { kind: "live" },
      { kind: "live" },
    ]);
  });

  it("an owned page (a terminal, an Agent, an Editor window) is never shown twice", () => {
    const layout = single({ id: "a", of: "agent", page: "ag1" });
    expect(() =>
      split(
        layout,
        "a",
        "right",
        { id: "b", of: "agent", page: "ag1" },
        {
          focus: true,
        },
      ),
    ).toThrow(/2 か所には表示しません/u);
    expect(() => newTab(layout, { id: "a", of: "terminal" }, true)).toThrow(
      /すでにあります/u,
    );
    // Nor read back shown twice from a state file.
    const twice = {
      tabs: [
        {
          root: { kind: "pane", id: "a", of: "agent", page: "ag1" },
          focused: "a",
        },
        {
          root: { kind: "pane", id: "b", of: "agent", page: "ag1" },
          focused: "b",
        },
      ],
      active: 0,
    };
    expect(readLayout(twice)).toBeUndefined();
    expect(OWNED).toEqual({
      terminal: true,
      agent: true,
      editor: true,
      browser: false,
      page: false,
      group: false,
      board: false,
    });
  });

  it("a terminal is its own page: always live", () => {
    const layout = split(single(t("a")), "a", "right", t("b"), {
      focus: true,
    });
    expect([...renderings(layout).values()]).toEqual([
      { kind: "live" },
      { kind: "live" },
    ]);
  });

  it("is kept through the state file, and a node moves whole, its rendering with it", () => {
    let layout = split(single(page("a", "tab1")), "a", "right", t("b"), {
      focus: true,
    });
    layout = split(layout, "b", "down", page("c", "tab1"), { focus: true });
    expect(renderings(layout).get("c")).toEqual({ kind: "live" });
    layout = move(layout, "a", "new-tab");
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    expect(panesIn(layout)).toEqual([
      { id: "b", tab: 0 },
      { id: "c", tab: 0 },
      { id: "a", tab: 1 },
    ]);
    // Moving the placeholder did not give it the rendering.
    expect(renderings(layout).get("a")).toEqual({ kind: "dimmed", at: "c" });
  });
});

describe("a tab in pixels", () => {
  it("tiles its rectangle exactly, a seam between each two, a drag's shares over its weights", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: true });
    layout = split(layout, "b", "down", t("c"), { focus: true });
    const rect = { x: 10, y: 20, width: 301, height: 100 };
    const { panes, seams } = layOutPixels(layout.tabs[0]!, rect, 1);
    expect(panes.get("a")).toEqual({ x: 10, y: 20, width: 150, height: 100 });
    expect(panes.get("b")).toEqual({ x: 161, y: 20, width: 150, height: 50 });
    expect(panes.get("c")).toEqual({ x: 161, y: 71, width: 150, height: 49 });
    expect(seams.map((one) => [one.path, one.index, one.line])).toEqual([
      [[], 0, { x: 160, y: 20, width: 1, height: 100 }],
      [[1], 0, { x: 161, y: 70, width: 150, height: 1 }],
    ]);
    const dragged = layOutPixels(layout.tabs[0]!, rect, 1, {
      path: "",
      shares: [0.25, 0.75],
    });
    expect(dragged.panes.get("a")?.width).toBe(75);
    // Zoomed: the pane is the whole rectangle, no seam.
    const zoomed = layOutPixels(zoom(layout, "c").tabs[0]!, rect, 1);
    expect([...zoomed.panes]).toEqual([["c", rect]]);
    expect(zoomed.seams).toEqual([]);
  });
});

describe("a tab's name", () => {
  it("is kept when a pane of the tab is focused or zoomed (a focus used to drop it)", () => {
    let layout = single(t("a"));
    layout = split(layout, "a", "right", t("b"), { focus: false });
    layout = renameTab(layout, "named");
    expect(focus(layout, "b").tabs[0]!.name).toBe("named");
    expect(zoom(layout, "b").tabs[0]!.name).toBe("named");
    expect(zoom(zoom(layout, "b"), "b").tabs[0]!.name).toBe("named");
  });

  // Seen while adding the tab's broadcast: a split, a close and a move
  // built the tab again from its panes and its name was gone.
  it("is kept when a pane of the tab is split off, closed or moved", () => {
    let layout = renameTab(single(t("a")), "named");
    layout = split(layout, "a", "right", t("b"), { focus: false });
    expect(layout.tabs[0]!.name).toBe("named");
    layout = split(layout, "b", "down", t("c"), { focus: false });
    layout = move(layout, "c", "left");
    expect(layout.tabs[0]!.name).toBe("named");
    expect(remove(layout, "c")!.tabs[0]!.name).toBe("named");
  });

  it("is the one the person gave, kept, and given back with an empty one", () => {
    let layout = renameTab(single(t("a")), "  build  ");
    expect(layout.tabs[0]!.name).toBe("build");
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    layout = renameTab(layout, "");
    expect(layout.tabs[0]!.name).toBeUndefined();
  });
});

describe("a pane holds a stack and shows its top", () => {
  const editor = (id: string, page: string) => ({
    id,
    of: "editor" as const,
    page,
  });

  it("puts a window over a terminal in its pane: the keyboard, the zoom and the size stay the pane's", () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: true });
    layout = zoom(focus(focus(layout, "a"), "b"), "b");
    const before = where(layout);
    const over = push(layout, "b", editor("e", "3"));
    expect(panesIn(over).map((one) => one.id)).toEqual(["a", "e"]);
    expect(over.tabs[0]).toMatchObject({
      focused: "e",
      previous: "a",
      zoomed: "e",
    });
    expect(where(over)["e"]).toBe(before["b"]);
    expect(covered(over)).toEqual([{ ref: t("b"), top: "e" }]);
    expect(holderOf(over, "terminal", "b")).toBe("e");
    expect(holderOf(over, "editor", "3")).toBe("e");
  });

  it("gives the pane back when its top ends: the terminal is shown again, with the keyboard", () => {
    const over = push(single(t("a")), "a", editor("e", "3"));
    const back = pop(over, "e");
    expect(back).toEqual(single(t("a")));
    // A pane with nothing under goes, as a removal.
    expect(pop(back!, "a")).toBeUndefined();
  });

  it("stacks more than one, and pops them in turn", () => {
    let layout = push(single(t("a")), "a", editor("e1", "3"));
    layout = push(layout, "e1", editor("e2", "4"));
    expect(covered(layout).map((one) => one.ref.id)).toEqual(["a", "e1"]);
    const once = pop(layout, "e2")!;
    expect(panesIn(once).map((one) => one.id)).toEqual(["e1"]);
    expect(covered(once).map((one) => one.ref.id)).toEqual(["a"]);
  });

  it("drops what ended under a pane, which then closes as any other", () => {
    const over = push(single(t("a")), "a", editor("e", "3"));
    const alone = uncover(over, "a");
    expect(covered(alone)).toEqual([]);
    expect(pop(alone, "e")).toBeUndefined();
  });

  it("a sibling split from the top stays when the top is popped", () => {
    let layout = push(single(t("a")), "a", editor("e", "3"));
    layout = split(layout, "e", "right", editor("f", "4"), { focus: true });
    const back = pop(layout, "e")!;
    expect(panesIn(back).map((one) => one.id)).toEqual(["a", "f"]);
    expect(back.tabs[0]!.focused).toBe("f");
  });

  it("moves whole, removes whole, and refuses an id or an owned page that is under a pane", () => {
    let layout = push(single(t("a")), "a", editor("e", "3"));
    layout = split(layout, "e", "right", t("b"), { focus: false });
    const moved = move(layout, "e", "new-tab");
    expect(covered(moved)).toEqual([{ ref: t("a"), top: "e" }]);
    expect(covered(remove(layout, "e")!)).toEqual([]);
    expect(() => split(layout, "b", "down", t("a"), { focus: false })).toThrow(
      /すでにペーン e の下にあります/u,
    );
    expect(() =>
      split(layout, "b", "down", editor("x", "3"), { focus: false }),
    ).toThrow(LayoutRefusal);
  });

  it("detaches the top: a pane of its own to the right with the keyboard, the pane showing what was under; refused over nothing", () => {
    const over = push(single(t("a")), "a", editor("e", "3"));
    const apart = detach(over, "e");
    expect(panesIn(apart).map((one) => one.id)).toEqual(["a", "e"]);
    expect(covered(apart)).toEqual([]);
    expect(apart.tabs[0]!.focused).toBe("e");
    expect(() => detach(apart, "e")).toThrow(/何にも重なっていない/u);
  });

  it("is kept through the state file, and a stack that names a page twice is not a layout", () => {
    const over = push(single(t("a")), "a", editor("e", "3"));
    expect(readLayout(JSON.parse(JSON.stringify(over)))).toEqual(over);
    const twice = {
      tabs: [
        {
          root: {
            kind: "pane",
            id: "e",
            of: "editor",
            page: "3",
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
    const two = split(single(t("a")), "a", "right", t("b"), { focus: false });
    return { ...two, tabs: [{ ...two.tabs[0]!, locked: true }] };
  };

  it("refuses, in a sentence, whatever would change its panes or their arrangement", () => {
    const layout = newTab(locked(), t("o"), false);
    const refused = [
      () => move(layout, "a", "right"),
      () => move(layout, "a", "new-tab"),
      () => move(layout, "o", { tab: 0 }),
      () => swap(layout, "a", "b"),
      () => rotate(layout, "a", false),
      () => moveTab(layout, 1),
      () => moveTab({ ...layout, active: 1 }, 0),
      () => pop(layout, "a"),
      () => retarget(layout, "a", "x"),
      () => split(layout, "a", "right", t("c"), { focus: false, bound: true }),
    ];
    for (const act of refused) {
      expect(act).toThrow(LayoutRefusal);
      expect(act).toThrow(/固定され.+。$/u);
    }
  });

  it("refuses as a locked tab's refusal, which a key answers with the lock mark", () => {
    const layout = newTab(locked(), t("o"), false);
    for (const act of [
      () => move(layout, "a", "right"),
      () => move(layout, "o", { tab: 0 }),
      () => swap(layout, "a", "b"),
      () => moveTab(layout, 1),
      () => allowed(layout, "add", ["a"]),
      () => allowed(layout, "close", ["b"]),
    ])
      expect(act).toThrow(LockedRefusal);
    // An ordinary refusal is not one.
    expect(() => move(layout, "o", "new-tab")).toThrow(LayoutRefusal);
    expect(() => move(layout, "o", "new-tab")).not.toThrow(LockedRefusal);
    expect(() => allowed(layout, "add", ["o"])).not.toThrow();
  });

  it("a pane asked for in it is made in the nearest ordinary tab, or a tab of its own", () => {
    const alone = split(locked(), "a", "down", t("c"), { focus: true });
    expect(alone.tabs[0]).toEqual(locked().tabs[0]);
    expect(alone.tabs).toHaveLength(2);
    expect(alone.active).toBe(1);
    // With ordinary tabs there: beside the pane with the keys in the
    // nearest, the screen staying where it is unless the keys were asked.
    const more = newTab(newTab(locked(), t("o"), false), t("p"), false);
    const made = split(more, "b", "right", t("c"), { focus: false });
    expect(made.active).toBe(0);
    expect(
      made.tabs.map((tab) =>
        panesIn({ tabs: [tab], active: 0 }).map((one) => one.id),
      ),
    ).toEqual([["a", "b"], ["o", "c"], ["p"]]);
    expect(landing(more, "o")).toBe("o");
    expect(landing(locked(), "a")).toBeUndefined();
    expect(split(more, "b", "right", t("c"), { focus: true }).active).toBe(1);
  });

  it("the tabs beside it are ordinary: made, moved among themselves and closed", () => {
    const more = newTab(newTab(locked(), t("o"), true), t("p"), true);
    expect(moveTab(more, 1).tabs.map((tab) => tab.focused)).toEqual([
      "a",
      "p",
      "o",
    ]);
    expect(remove(more, "p")!.tabs).toHaveLength(2);
  });

  it("is made first, of two pages, and follows the page its pane is for", () => {
    let n = 0;
    const mint = () => `m${String(++n)}`;
    const made = lockedPair(
      single(t("o")),
      [{ of: "board" }, { of: "agent" }],
      mint,
    );
    expect(made.active).toBe(1);
    expect(made.tabs[0]).toMatchObject({ locked: true, focused: "m2" });
    expect(leaves(made).map((one) => [one.id, one.of, one.page])).toEqual([
      ["m1", "board", undefined],
      ["m2", "agent", undefined],
      ["o", "terminal", undefined],
    ]);
    expect(lockedPair(made, [{ of: "board" }, { of: "agent" }], mint)).toBe(
      made,
    );
    const led = lockedPair(
      made,
      [{ of: "board" }, { of: "agent", page: "a-1" }],
      mint,
    );
    // The pane for the leader is a new one in its place, with the keys:
    // a pane's page is never replaced.
    expect(leaves(led)[1]).toMatchObject({
      id: "m3",
      of: "agent",
      page: "a-1",
    });
    expect(led.tabs[0]!.focused).toBe("m3");
    expect(
      lockedPair(undefined, [{ of: "board" }, { of: "agent" }], mint).tabs,
    ).toHaveLength(1);
    expect(withoutLocked(led)).toEqual(single(t("o")));
    expect(withoutLocked(locked())).toBeUndefined();
  });

  it("still moves the keyboard, the shares and the zoom, and reads back locked", () => {
    const layout = locked();
    expect(focus(layout, "b").tabs[0]!).toMatchObject({
      focused: "b",
      locked: true,
    });
    expect(zoom(layout, "a").tabs[0]!).toMatchObject({
      zoomed: "a",
      locked: true,
    });
    const sized = resize(layout, "a", { width: 30 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "a")!.width).toBe(30);
    expect(sized.tabs[0]!.locked).toBe(true);
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("lets a page open over a pane and close again, and refuses to detach it", () => {
    const over = push(locked(), "a", { id: "e", of: "editor" });
    expect(panesIn(over).map((one) => one.id)).toEqual(["e", "b"]);
    expect(over.tabs[0]!.locked).toBe(true);
    expect(() => detach(over, "e")).toThrow(/固定され/u);
    expect(panesIn(pop(over, "e")!).map((one) => one.id)).toEqual(["a", "b"]);
  });
});

describe("two bound panes", () => {
  // a | (e ‖ p) | z, the pair made from e.
  const bound = (): WorkspaceLayout => {
    let layout = split(single(t("a")), "a", "right", t("e"), { focus: false });
    layout = split(layout, "e", "right", t("z"), { focus: false });
    return split(layout, "e", "right", t("p"), { focus: false, bound: true });
  };
  const order = (layout: WorkspaceLayout) =>
    layout.tabs.map((tab) => paneIdsOf(tab.root));

  it("are one unit of exactly two, kept through a save, and no third joins", () => {
    const layout = bound();
    expect(order(layout)).toEqual([["a", "e", "p", "z"]]);
    expect(unitOf(layout, "e")).toEqual(["e", "p"]);
    expect(unitOf(layout, "p")).toEqual(["e", "p"]);
    expect(unitOf(layout, "a")).toEqual(["a"]);
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    expect(() =>
      split(layout, "p", "right", t("q"), { focus: false, bound: true }),
    ).toThrow(/結ばれています/u);
  });

  it("a split asked from a member lands beside the pair, never inside it", () => {
    const layout = split(bound(), "e", "right", t("n"), { focus: false });
    expect(order(layout)).toEqual([["a", "e", "p", "n", "z"]]);
    expect(unitOf(layout, "e")).toEqual(["e", "p"]);
    const below = split(bound(), "p", "down", t("n"), { focus: false });
    expect(unitOf(below, "p")).toEqual(["e", "p"]);
    expect(unitOf(below, "n")).toEqual(["n"]);
  });

  it("move, swap and rotate as one, their order kept", () => {
    const layout = bound();
    const edge = move(layout, "p", "left");
    expect(order(edge)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(edge, "e")).toEqual(["e", "p"]);
    const tabbed = move(layout, "e", "new-tab");
    expect(order(tabbed)).toEqual([
      ["a", "z"],
      ["e", "p"],
    ]);
    expect(unitOf(tabbed, "p")).toEqual(["e", "p"]);
    const back = move(tabbed, "p", { tab: 0 });
    expect(unitOf(back, "e")).toEqual(["e", "p"]);
    expect(back.tabs).toHaveLength(1);
    const swapped = swap(layout, "p", "a");
    expect(order(swapped)).toEqual([["e", "p", "a", "z"]]);
    expect(unitOf(swapped, "p")).toEqual(["e", "p"]);
    expect(() => swap(layout, "e", "p")).toThrow(/入れ替えられません/u);
    const turned = rotate(layout, "e", false);
    expect(order(turned)).toEqual([["z", "a", "e", "p"]]);
    expect(unitOf(turned, "e")).toEqual(["e", "p"]);
    expect(swapPartner(layout, "e")).toBe("z");
  });

  it("the share between the two still moves, and each zooms by itself", () => {
    const layout = bound();
    const sized = resize(layout, "p", { width: 10 }, AREA);
    expect(layOut(sized, AREA).find((one) => one.id === "p")!.width).toBe(10);
    expect(unitOf(sized, "p")).toEqual(["e", "p"]);
    expect(zoom(layout, "p").tabs[0]!.zoomed).toBe("p");
    expect(go(focus(layout, "e"), "right", AREA).tabs[0]!.focused).toBe("p");
  });

  it("one left alone is an ordinary pane again", () => {
    const alone = remove(bound(), "p")!;
    expect(order(alone)).toEqual([["a", "e", "z"]]);
    expect(unitOf(alone, "e")).toEqual(["e"]);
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
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = newTab(layout, t("c"), false);
    return split(
      layout,
      "c",
      "right",
      { id: "e", of: "editor" },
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
    expect(receivesBroadcast(on, "c")).toBe(true);
    expect(receivesBroadcast(on, "e")).toBe(false);
    expect(receivesBroadcast(on, "a")).toBe(false);
  });

  it("a terminal under another page does not receive, and does again when it is on top", () => {
    const on = setBroadcast(two(), 0, "on");
    const covered_ = push(on, "b", { id: "f", of: "editor" });
    expect(broadcastReceivers(covered_)).toEqual([["a"]]);
    expect(broadcastReceivers(pop(covered_, "f")!)).toEqual([["a", "b"]]);
  });

  it("a zoomed pane changes nothing: every terminal of the tab still receives", () => {
    const on = zoom(setBroadcast(two(), 0, "on"), "a");
    expect(broadcastReceivers(on)).toEqual([["a", "b"]]);
  });

  it("a pane that comes or goes joins or leaves; one terminal left, it stays on", () => {
    let on = setBroadcast(two(), 0, "on");
    on = split(on, "a", "down", t("d"), { focus: false });
    expect(broadcastReceivers(on)).toEqual([["a", "d", "b"]]);
    on = remove(remove(on, "d")!, "b")!;
    expect(on.tabs[0]!.broadcast).toBe(true);
    expect(broadcastReceivers(on)).toEqual([["a"]]);
    // Moved into the tab: it receives there; moved out: it does not.
    on = move(on, "c", { tab: 0 });
    expect(broadcastReceivers(on)).toEqual([["a", "c"]]);
    on = move(on, "c", "new-tab");
    expect(broadcastReceivers(on)).toEqual([["a"]]);
  });

  it("is refused in a tab with no terminal, and for a tab that is not there", () => {
    const editors = single({ id: "e", of: "editor" });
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
    const read = readLayout(JSON.parse(JSON.stringify(on)));
    expect(read?.tabs.map((tab) => tab.broadcast)).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("a pane or a tab goes into another tab", () => {
  /** Tab 1: a | b. Tab 2: c over d. */
  const two = () => {
    let layout = split(single(t("a")), "a", "right", t("b"), { focus: false });
    layout = newTab(layout, t("c"), false);
    return split(layout, "c", "down", t("d"), { focus: false });
  };

  it("a pane goes along a whole edge of another tab", () => {
    const layout = move(two(), "a", { tab: 1, side: "left" });
    expect(where(layout)).toEqual({
      b: "0:0,0 100x40",
      a: "1:0,0 33x40",
      c: "1:33,0 67x20",
      d: "1:33,20 67x20",
    });
  });

  it("a pane alone in its tab goes too, and its tab closes", () => {
    let layout = newTab(two(), t("e"), false);
    layout = move(layout, "e", { tab: 0, side: "down" });
    expect(layout.tabs).toHaveLength(2);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "e"]);
    // The target is found by its pane: the index moved under it.
    layout = move(newTab(single(t("x")), t("y"), false), "x", {
      tab: 1,
      side: "right",
    });
    expect(layout.tabs.map((tab) => paneIdsOf(tab.root))).toEqual([["y", "x"]]);
  });

  it("a whole tab goes beside a pane, its panes as they were", () => {
    const layout = joinTab(two(), 1, { beside: "b", side: "down" });
    expect(layout.tabs).toHaveLength(1);
    expect(where(layout)).toEqual({
      a: "0:0,0 50x40",
      b: "0:50,0 50x20",
      c: "0:50,20 50x10",
      d: "0:50,30 50x10",
    });
  });

  it("a whole tab goes along an edge of another, which stays on screen", () => {
    const layout = joinTab(selectTab(two(), 1), 0, { tab: 1, side: "up" });
    expect(layout.active).toBe(0);
    expect(paneIdsOf(layout.tabs[0]!.root)).toEqual(["a", "b", "c", "d"]);
  });

  it("refuses a tab into itself, a tab there is not, and a locked one", () => {
    expect(() => joinTab(two(), 0, { beside: "a", side: "left" })).toThrow(
      LayoutRefusal,
    );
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
    expect(() => joinTab(locked, 1, { beside: "a", side: "left" })).toThrow(
      LockedRefusal,
    );
    expect(() => move(locked, "c", { tab: 0, side: "left" })).toThrow(
      LockedRefusal,
    );
  });
});

describe("a split: as asked, a narrow one stacked", () => {
  // 120 columns by 40 rows; a split sideways keeps 20 columns.
  const area = { cols: 120, rows: 40, least: { cols: 20 } };
  const term = (n: number) =>
    ({ id: `rsplit${String(n)}`, of: "terminal" }) as const;
  /** `key` pressed again and again in the pane with the keys. */
  const pressed = (times: number, direction: "right" | "down" = "right") => {
    let layout = single(term(0));
    for (let n = 1; n <= times; n += 1) {
      const focused = layout.tabs[0]!.focused;
      const at = splitPlace(layout, focused, direction, 0.5, area);
      layout = split(layout, at.of, at.direction, term(n), { focus: true });
    }
    return layout;
  };

  it("sideways while both parts keep the least width, then stacked under the pane, never refused", () => {
    // 120 → 60 | 60 → 60 | 30 | 30: the next would be 15 wide.
    const three = pressed(2);
    expect(layOut(three, area).map((one) => one.width)).toEqual([60, 30, 30]);
    expect(splitPlace(three, "rsplit2", "right", 0.5, area)).toEqual({
      of: "rsplit2",
      direction: "down",
    });
    // Pressed on and on: every one stacks in the pane with the keys, however
    // low the panes come out; none goes to another pane, none is refused.
    const many = pressed(12);
    const panes = layOut(many, area);
    expect(panes).toHaveLength(13);
    for (const pane of panes) expect(pane.width).toBeGreaterThanOrEqual(20);
    expect(Math.min(...panes.map((one) => one.height))).toBeLessThan(8);
  });

  it("a split up or down is made as asked, however low its panes", () => {
    const many = pressed(8, "down");
    expect(layOut(many, area)).toHaveLength(9);
    const small = { cols: 30, rows: 4, least: { cols: 20 } };
    expect(splitPlace(single(term(0)), "rsplit0", "down", 0.5, small)).toEqual({
      of: "rsplit0",
      direction: "down",
    });
  });

  it("a pane too narrow to divide sideways is stacked on, not refused", () => {
    const small = { cols: 30, rows: 12, least: { cols: 20 } };
    expect(splitPlace(single(term(0)), "rsplit0", "right", 0.5, small)).toEqual(
      { of: "rsplit0", direction: "down" },
    );
  });

  it("a pane along the tab's edge is never a split's target: a split from it goes beside the pane with the most room", () => {
    // A 30-column tree at the left of a 90-column terminal.
    const beside = edgeSplit(
      single(term(0)),
      "rsplit0",
      "left",
      term(1),
      { cells: 30, focus: true },
      area,
    );
    expect(splitPlace(beside, "rsplit1", "right", 0.5, area)).toEqual({
      of: "rsplit0",
      direction: "right",
    });
    expect(splitPlace(beside, "rsplit1", "down", 0.5, area)).toEqual({
      of: "rsplit0",
      direction: "down",
    });
    // Where that pane is too narrow to divide sideways, it is stacked on.
    const narrow = { cols: 50, rows: 40, least: { cols: 20 } };
    expect(splitPlace(beside, "rsplit1", "right", 0.5, narrow)).toEqual({
      of: "rsplit0",
      direction: "down",
    });
    // Alone in its tab, it is the one there is.
    const alone = remove(beside, "rsplit0")!;
    expect(splitPlace(alone, "rsplit1", "right", 0.5, area)).toEqual({
      of: "rsplit1",
      direction: "right",
    });
    // Read back from the state file, it is still the side pane.
    expect(
      leaves(readLayout(JSON.parse(JSON.stringify(beside)))!).find(
        (one) => one.id === "rsplit1",
      )?.side,
    ).toBe(true);
  });

  it("a pane along the edge takes its room from every pane in proportion and gives it back exactly", () => {
    // [0 | 1] at 2 : 1, then [2 / 3] stacked: the tree comes and goes
    // over and over, and the tab is what it was each time.
    const two = split(single(term(0)), "rsplit0", "right", term(1), {
      focus: true,
      share: 1 / 3,
    });
    const before = split(two, "rsplit1", "down", term(2), { focus: true });
    const tree = { id: "rtree0001", of: "editor" } as const;
    let now = before;
    for (let n = 0; n < 5; n += 1) {
      const shown = edgeSplit(
        now,
        now.tabs[0]!.focused,
        "left",
        tree,
        { cells: 30, focus: true },
        area,
      );
      const cells = layOut(shown, area);
      const at = (id: string) => cells.find((one) => one.id === id)!;
      expect([at(tree.id).left, at(tree.id).width]).toEqual([0, 30]);
      expect(at(tree.id).height).toBe(area.rows);
      // The others keep their proportion: 2 : 1 of the 90 left.
      expect([at("rsplit0").width, at("rsplit1").width]).toEqual([60, 30]);
      expect(leaves(shown).find((one) => one.id === tree.id)?.side).toBe(true);
      now = remove(shown, tree.id)!;
      expect(now.tabs[0]!.root).toEqual(before.tabs[0]!.root);
    }
    // A tab that is a column of panes is wrapped, and unwrapped as it was.
    const column = split(single(term(0)), "rsplit0", "down", term(1), {
      focus: true,
    });
    const shown = edgeSplit(
      column,
      "rsplit1",
      "left",
      tree,
      { cells: 30, focus: false },
      area,
    );
    expect(shown.tabs[0]!.focused).toBe("rsplit1");
    expect(remove(shown, tree.id)!.tabs[0]!.root).toEqual(column.tabs[0]!.root);
  });

  it("an area nobody measured has no minimum", () => {
    expect(
      splitPlace(single(term(0)), "rsplit0", "right", 0.5, {
        cols: 4,
        rows: 4,
      }),
    ).toEqual({ of: "rsplit0", direction: "right" });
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
  const tree = { id: "rtree0001", of: "editor" } as const;
  const widths = (layout: WorkspaceLayout, at = area) =>
    Object.fromEntries(layOut(layout, at).map((one) => [one.id, one.width]));
  /** The tree (30 columns, fixed) left of a and b, side by side. */
  const three = () =>
    edgeSplit(
      split(single(t("a")), "a", "right", t("b"), { focus: true }),
      "a",
      "left",
      tree,
      { cells: 30, focus: false },
      area,
    );

  it("the file tree comes fixed: panes made, closed, evened and the window resized leave its width", () => {
    let layout = three();
    expect(leaves(layout).find((one) => one.id === tree.id)?.fixed).toEqual({
      width: 300,
    });
    expect(widths(layout)).toEqual({ [tree.id]: 30, a: 45, b: 45 });
    layout = split(layout, "b", "right", t("c"), { focus: true });
    expect(widths(layout)[tree.id]).toBe(30);
    layout = remove(layout, "a")!;
    layout = remove(layout, "c")!;
    expect(widths(layout)).toEqual({ [tree.id]: 30, b: 90 });
    expect(widths(equalize(layout))[tree.id]).toBe(30);
    expect(widths(layout, { ...area, cols: 200 })).toEqual({
      [tree.id]: 30,
      b: 170,
    });
  });

  it("only a resize of the pane itself changes its size; another's trades with the panes not fixed", () => {
    const layout = three();
    const other = resize(layout, "b", { width: 40 }, area);
    expect(widths(other)).toEqual({ [tree.id]: 30, a: 50, b: 40 });
    const own = resize(layout, tree.id, { width: 20 }, area);
    expect(widths(own)[tree.id]).toBe(20);
    expect(leaves(own).find((one) => one.id === tree.id)?.fixed).toEqual({
      width: 200,
    });
    // With no pane but fixed ones to trade with, a resize is refused.
    const alone = remove(layout, "a")!;
    expect(() => resize(alone, "b", { width: 40 }, area)).toThrow(
      LayoutRefusal,
    );
  });

  it("a border of it dragged sets its size, in pixels", () => {
    const layout = divide(three(), 0, [], [250, 400, 500]);
    expect(leaves(layout).find((one) => one.id === tree.id)?.fixed).toEqual({
      width: 250,
    });
    expect(widths(layout)[tree.id]).toBe(25);
  });

  it("fixing and freeing move nothing", () => {
    const two = split(single(t("a")), "a", "right", t("b"), {
      focus: true,
      share: 1 / 3,
    });
    const fixed = fixSize(two, "a", "on", area);
    expect(leaves(fixed).find((one) => one.id === "a")?.fixed).toEqual({
      width: 800,
      height: 800,
    });
    expect(widths(fixed)).toEqual(widths(two));
    expect(fixSize(fixed, "a", "on", area)).toBe(fixed);
    const freed = fixSize(fixed, "a", "toggle", area);
    expect(leaves(freed).find((one) => one.id === "a")?.fixed).toBeUndefined();
    expect(widths(freed)).toEqual(widths(two));
    // The tree freed keeps its 30 columns, and shares by them from now on:
    // 30 : 45 of 120 once a is gone.
    const tree3 = fixSize(three(), tree.id, "off", area);
    expect(widths(tree3)).toEqual({ [tree.id]: 30, a: 45, b: 45 });
    expect(widths(remove(tree3, "a")!)[tree.id]).toBe(48);
  });

  it("the edges: a window too narrow takes from the fixed panes, which come back; all fixed share by weight", () => {
    const layout = three();
    // 50 columns: a and b keep their 20 each, the tree gives way to 10.
    expect(widths(layout, { ...area, cols: 50 })).toEqual({
      [tree.id]: 10,
      a: 20,
      b: 20,
    });
    expect(widths(layout)[tree.id]).toBe(30);
    // Every child fixed: the weights alone.
    const all = fixSize(
      fixSize(
        split(single(t("a")), "a", "right", t("b"), { focus: true }),
        "a",
        "on",
        area,
      ),
      "b",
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
    expect(panes.get("a")?.width).toBe(450);
    const back = readLayout(JSON.parse(JSON.stringify(layout)))!;
    expect(leaves(back).find((one) => one.id === tree.id)?.fixed).toEqual({
      width: 300,
    });
  });
});
