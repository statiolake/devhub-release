import { describe, expect, it } from "vitest";
import {
  divide,
  equalize,
  focus,
  go,
  LayoutRefusal,
  move,
  moveTab,
  newTab,
  place,
  readLayout,
  remove,
  resize,
  residents,
  selectTab,
  single,
  split,
  zoom,
  type WorkspaceLayout,
} from "./layoutTree.js";

const AREA = { cols: 100, rows: 40 };

function where(layout: WorkspaceLayout) {
  return Object.fromEntries(
    place(layout, AREA).map((p) => [
      p.id,
      `${String(p.tab)}:${String(p.left)},${String(p.top)} ${String(p.width)}x${String(p.height)}`,
    ]),
  );
}

describe("the layout tree", () => {
  it("splits beside a pane, and a split of the same way joins its parent", () => {
    let layout = single("a");
    layout = split(layout, "a", "right", "b", { focus: true });
    expect(where(layout)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    layout = split(layout, "b", "right", "c", { focus: false });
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
    layout = split(layout, "a", "down", "d", { focus: false, share: 0.25 });
    expect(where(layout)["a"]).toBe("0:0,0 50x30");
    expect(where(layout)["d"]).toBe("0:0,30 50x10");
    layout = split(layout, "a", "left", "e", { focus: false });
    expect(where(layout)["e"]).toBe("0:0,0 25x30");
  });

  it("takes a pane out: its sibling takes its place and the keyboard", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: true });
    layout = split(layout, "b", "down", "c", { focus: true });
    const after = remove(layout, "c")!;
    expect(after.tabs[0]!.focused).toBe("b");
    expect(where(after)).toEqual({ a: "0:0,0 50x40", b: "0:50,0 50x40" });
    expect(remove(single("a"), "a")).toBeUndefined();
  });

  it("drops an empty tab and keeps the shown one shown", () => {
    let layout = newTab(newTab(single("a"), "b", false), "c", true);
    expect(layout.active).toBe(2);
    layout = remove(layout, "b")!;
    expect(layout.tabs.length).toBe(2);
    expect(layout.active).toBe(1);
    expect(residents(layout).map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("goes to the neighbour across the middle of the focused pane", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: false });
    layout = split(layout, "b", "down", "c", { focus: false, share: 0.25 });
    layout = go(layout, "right", AREA);
    expect(layout.tabs[0]!.focused).toBe("b");
    layout = go(layout, "down", AREA);
    expect(layout.tabs[0]!.focused).toBe("c");
    layout = go(layout, "left", AREA);
    expect(layout.tabs[0]!.focused).toBe("a");
    expect(() => go(layout, "left", AREA)).toThrow(LayoutRefusal);
  });

  it("zooms one pane and gives it back; going is refused while zoomed", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: false });
    layout = zoom(layout, "b");
    expect(layout.tabs[0]!.zoomed).toBe("b");
    expect(layout.tabs[0]!.focused).toBe("b");
    expect(() => go(layout, "left", AREA)).toThrow(/zoomed/u);
    layout = zoom(layout, "b");
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
    expect(() => zoom(single("a"), "a")).toThrow(/alone/u);
    // Focusing another pane ends the zoom.
    layout = focus(zoom(layout, "b"), "a");
    expect(layout.tabs[0]!.zoomed).toBeUndefined();
  });

  it("sizes a pane in cells, its siblings giving the difference", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: false });
    layout = split(layout, "b", "down", "c", { focus: false });
    layout = resize(layout, "c", { width: 30, height: 10 }, AREA);
    expect(where(layout)).toEqual({
      a: "0:0,0 70x40",
      b: "0:70,0 30x30",
      c: "0:70,30 30x10",
    });
    expect(() => resize(single("a"), "a", { width: 3 }, AREA)).toThrow(
      /no neighbour/u,
    );
    expect(where(equalize(layout))["a"]).toBe("0:0,0 50x40");
  });

  it("shares a split out as a border was dragged, and refuses a stale path", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: false });
    layout = split(layout, "b", "down", "c", { focus: false });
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
    let layout = split(single("a"), "a", "right", "b", { focus: false });
    layout = split(layout, "b", "right", "c", { focus: false });
    const edge = move(layout, "a", "down");
    expect(where(edge)["a"]).toBe("0:0,27 100x13");
    const own = move(layout, "c", "new-tab");
    expect(own.tabs.length).toBe(2);
    expect(residents(own)).toContainEqual({ id: "c", tab: 1 });
    const back = move(own, "c", { tab: 0 });
    expect(back.tabs.length).toBe(1);
    expect(() => move(single("a"), "a", "left")).toThrow(/alone/u);
  });

  it("selects and moves tabs", () => {
    let layout = newTab(newTab(single("a"), "b", false), "c", false);
    expect(selectTab(layout, "prev").active).toBe(2);
    expect(selectTab(layout, "next").active).toBe(1);
    layout = moveTab(layout, 2);
    expect(residents(layout).map((r) => r.id)).toEqual(["b", "c", "a"]);
    expect(layout.active).toBe(2);
    expect(() => selectTab(layout, 5)).toThrow(/no tab 6/u);
  });

  it("reads back what it wrote, and refuses what is not a layout", () => {
    let layout = split(single("a"), "a", "right", "b", { focus: true });
    layout = zoom(newTab(layout, "c", false), "a");
    expect(readLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    expect(readLayout({ tabs: [] })).toBeUndefined();
    // The same resident twice is no layout.
    expect(
      readLayout({
        tabs: [
          { root: { kind: "resident", id: "a" }, focused: "a" },
          { root: { kind: "resident", id: "a" }, focused: "a" },
        ],
        active: 0,
      }),
    ).toBeUndefined();
  });
});
