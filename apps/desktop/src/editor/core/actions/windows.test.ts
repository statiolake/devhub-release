import { describe, expect, it } from "vitest";
import {
  layoutRects,
  windowsOf,
  type Direction,
  type LayoutNode,
} from "../../session/layout";
import { SessionStore } from "../../session/host";
import { setModified } from "../../session/buffers";
import {
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  emptySession,
  ok,
  type Session,
  type Step,
} from "../../session/model";
import { openPath } from "../../session/open";
import { focusWindow, quitRefusal, splitWindow } from "../../session/windows";
import { vim } from "../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function shape(node: LayoutNode): string {
  if (node.kind === "window") return String(node.window);
  return `${node.kind === "row" ? "row" : "col"}(${node.children.map((c) => shape(c.node)).join(" ")})`;
}

const layout = (s: SessionStore) => shape(currentTabPage(s.state).layout);
const here = (s: SessionStore) => currentWindowId(s.state);

/** One window on buffer 1 ("a"). */
function one(): SessionStore {
  return new SessionStore({
    session: must(openPath(must(emptySession("/work")), { path: "a" })),
    effects: [],
  });
}

/** Windows 1, 2, 3 side by side on one tab page (window 3 is current). */
function three(): SessionStore {
  let s = must(openPath(must(emptySession("/work")), { path: "a" }));
  s = must(splitWindow(s, { side: "right" }));
  s = must(splitWindow(s, { side: "right" }));
  return new SessionStore({ session: s, effects: [] });
}

describe("CTRL-W s v n", () => {
  it("split above and to the left, and make the new window current", () => {
    const s = one();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>s");
    expect(layout(s)).toBe("col(2 1)");
    expect(here(s)).toBe(2);
    expect(s.effects).toEqual([{ type: "openWindow", window: 2, from: 1 }]);
    const t = one();
    vim("a‖bc", { session: t }).keys("<C-w>v");
    expect(layout(t)).toBe("row(2 1)");
    expect(here(t)).toBe(2);
  });

  it("the control forms do the same", () => {
    const s = one();
    vim("a‖bc", { session: s }).keys("<C-w><C-v>");
    expect(layout(s)).toBe("row(2 1)");
  });

  it("n opens a new empty buffer", () => {
    const s = one();
    vim("a‖bc", { session: s }).keys("<C-w>n");
    expect(layout(s)).toBe("col(2 1)");
    expect(currentWindow(s.state).buffer).toBe(2);
    expect(s.state.buffers.get(2)?.kind).toBe("untitled");
  });

  it("run once with N cursors", () => {
    const s = one();
    const v = vim("|a|b|c", { session: s });
    v.keys("<C-w>s");
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-W w W p t b", () => {
  it("w goes to the next window round, W to the previous, a count to window N", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    expect(here(s)).toBe(3);
    v.keys("<C-w>w");
    expect(here(s)).toBe(windowsOf(currentTabPage(s.state).layout)[0]);
    v.keys("<C-w>W");
    expect(here(s)).toBe(3);
    v.keys("2<C-w>w");
    expect(here(s)).toBe(windowsOf(currentTabPage(s.state).layout)[1]);
    v.keys("9<C-w>W");
    expect(here(s)).toBe(windowsOf(currentTabPage(s.state).layout)[2]);
    v.keys("<C-w><C-w>");
    expect(here(s)).toBe(windowsOf(currentTabPage(s.state).layout)[0]);
  });

  it("t and b go to the first and the last window", () => {
    const s = three();
    const order = windowsOf(currentTabPage(s.state).layout);
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>t");
    expect(here(s)).toBe(order[0]);
    v.keys("<C-w>b");
    expect(here(s)).toBe(order[2]);
  });

  it("p goes to the previous window, and beeps where there is none", () => {
    const s = three();
    const was = here(s);
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>t<C-w>p");
    expect(here(s)).toBe(was);
    const lone = one();
    const w = vim("a‖bc", { session: lone });
    w.keys("<C-w>p");
    expect(here(lone)).toBe(1);
    expect(w.engine.lastFailed).toBe(true);
  });

  it("run once with N cursors", () => {
    const s = three();
    const v = vim("|a|b|c", { session: s });
    v.keys("<C-w>t");
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-W c q o =", () => {
  it("c and q close the window; in the last one q closes its buffer, not a modified one", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>c");
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(2);
    v.keys("<C-w>q");
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(1);
    expect(s.effects.filter((e) => e.type === "closeWindow")).toHaveLength(2);
    s.apply(ok(setModified(s.state, currentWindow(s.state).buffer, true)));
    v.keys("<C-w>q");
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(1);
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message).toEqual({
      text: quitRefusal("a"),
      error: true,
    });
    s.apply(ok(setModified(s.state, currentWindow(s.state).buffer, false)));
    v.keys("<C-w>q");
    expect(v.engine.lastFailed).toBe(false);
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(1);
    expect(bufferOf(s.state, currentWindow(s.state).buffer).kind).toBe(
      "untitled",
    );
  });

  it("o closes every other window; with one window it says so", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>o");
    expect(layout(s)).toBe(String(here(s)));
    v.keys("<C-w>o");
    expect(JSON.stringify(v.engine.message)).toContain(
      "既にウィンドウは 1 つしかありません",
    );
  });

  it("= makes the windows equal", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>=");
    const tab = currentTabPage(s.state);
    if (tab.layout.kind === "window") throw new Error("expected a split");
    expect(new Set(tab.layout.children.map((c) => c.size)).size).toBe(1);
  });

  it("run once with N cursors", () => {
    const s = three();
    const v = vim("|a|b|c", { session: s });
    v.keys("<C-w>c");
    expect(windowsOf(currentTabPage(s.state).layout)).toHaveLength(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-W x r R H J K L T", () => {
  it("x exchanges with the next window and the other becomes current", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    const before = shape(currentTabPage(s.state).layout);
    v.keys("<C-w>x");
    expect(layout(s)).not.toBe(before);
    expect(here(s)).not.toBe(3);
    expect(windowsOf(currentTabPage(s.state).layout).sort()).toEqual([1, 2, 3]);
  });

  it("{N}x exchanges with window N of the row", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("1<C-w>x");
    expect(layout(s)).toBe("row(3 2 1)");
    expect(here(s)).toBe(1);
  });

  it("r rotates down, R up, the current window staying current", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    const start = windowsOf(currentTabPage(s.state).layout);
    v.keys("<C-w>r");
    const rotated = windowsOf(currentTabPage(s.state).layout);
    expect(rotated).toEqual([start[2], start[0], start[1]]);
    expect(here(s)).toBe(3);
    v.keys("<C-w>R");
    expect(windowsOf(currentTabPage(s.state).layout)).toEqual(start);
    v.keys("2<C-w>r");
    expect(windowsOf(currentTabPage(s.state).layout)).toEqual([
      start[1],
      start[2],
      start[0],
    ]);
  });

  it("r fails with E443 when another window is split", () => {
    const s = three();
    const state = must(splitWindow(s.state, { side: "above", window: 2 }));
    const t = new SessionStore({ session: state, effects: [] });
    const v = vim("a‖bc", { session: t });
    v.keys("<C-w>b<C-w>r");
    expect(v.engine.lastFailed).toBe(true);
    expect(JSON.stringify(v.engine.message)).toContain("E443");
  });

  it("H J K L move the window to an edge, the full width or height", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>J");
    expect(layout(s)).toBe("col(row(1 2) 3)");
    v.keys("<C-w>K");
    expect(layout(s)).toBe("col(3 row(1 2))");
    v.keys("<C-w>H");
    expect(layout(s)).toBe("row(3 1 2)");
    v.keys("<C-w>L");
    expect(layout(s)).toBe("row(1 2 3)");
  });

  it("T moves the window to a new tab page; with one window it says so", () => {
    const s = three();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>T");
    expect(s.state.tabPages).toHaveLength(2);
    expect(s.state.currentTab).toBe(1);
    expect(here(s)).toBe(3);
    expect(layout(s)).toBe("3");
    v.keys("<C-w>T");
    expect(s.state.tabPages).toHaveLength(2);
    expect(JSON.stringify(v.engine.message)).toContain(
      "既にウィンドウは 1 つしかありません",
    );
  });

  it("run once with N cursors", () => {
    const s = three();
    const v = vim("|a|b|c", { session: s });
    v.keys("<C-w>H");
    expect(layout(s)).toBe("row(3 1 2)");
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

// ---- by geometry: h j k l, the resize keys, a count on s v n ------------------------

/** The page in cells: 80 columns, 24 rows, a status line of one row and a separator of one column. */
const AREA = { x: 0, y: 0, width: 80, height: 24 };
const GEOMETRY = {
  area: AREA,
  lineHeight: 1,
  cellWidth: 1,
  frame: { height: 1, width: 1 },
};

function sized(session: Session, edges: Direction[] = []): SessionStore {
  return new SessionStore({ session, effects: [] }, undefined, {
    geometry: () => GEOMETRY,
    pastEdge: (direction) => {
      edges.push(direction);
      // the left edge: nothing the first time, then the file tree
      return (
        direction === "left" && edges.filter((e) => e === "left").length > 1
      );
    },
  });
}

const rect = (s: SessionStore, w = here(s)) =>
  layoutRects(currentTabPage(s.state).layout, AREA).get(w);

/** 1 | col(2 above 3): window 3 current. */
function grid(): Session {
  let s = must(openPath(must(emptySession("/work")), { path: "a" }));
  s = must(splitWindow(s, { side: "right" }));
  s = must(splitWindow(s, { side: "below" }));
  return s;
}

describe("CTRL-W h j k l", () => {
  it("go to the window beside by the geometry, count windows on", () => {
    const s = sized(grid());
    const v = vim("a‖bc", { session: s });
    expect(layout(s)).toBe("row(1 col(2 3))");
    v.keys("<C-w>k");
    expect(here(s)).toBe(2);
    v.keys("<C-w>j");
    expect(here(s)).toBe(3);
    v.keys("<C-w>h");
    expect(here(s)).toBe(1);
    v.keys("<C-w>l");
    expect(here(s)).toBe(2);
    v.keys("<C-w><C-j>");
    expect(here(s)).toBe(3);
    v.keys("<C-w><C-h><C-w><C-l>");
    expect(here(s)).toBe(2);
    v.keys("<C-w><Down><C-w><Left><C-w><Right><C-w><Up>");
    expect(here(s)).toBe(2);
  });

  it("with a count, that many windows on, stopping at the last", () => {
    let session = must(openPath(must(emptySession("/work")), { path: "a" }));
    session = must(splitWindow(session, { side: "below" }));
    session = must(splitWindow(session, { side: "below" }));
    const s = sized(session);
    const v = vim("a‖bc", { session: s });
    expect(layout(s)).toBe("col(1 2 3)");
    v.keys("2<C-w>k");
    expect(here(s)).toBe(1);
    v.keys("5<C-w>j");
    expect(here(s)).toBe(3);
  });

  it("from where the cursor is: the window beside its line", () => {
    // 1 left, col(2 3) right; from 1, l goes to 2 or 3 by the cursor's row
    let session = grid();
    session = must(focusWindow(session, { to: "top" }));
    const s = sized(session);
    const v = vim(
      "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n16\n17\n‖18",
      {
        session: s,
        view: { height: 23 },
      },
    );
    v.keys("<C-w>l");
    expect(here(s)).toBe(3);
  });

  it("beep at the edge; at the left one the page may take the focus", () => {
    const edges: Direction[] = [];
    const s = sized(grid(), edges);
    const v = vim("a‖bc", { session: s });
    v.keys("<C-w>l");
    expect(v.engine.lastFailed).toBe(true);
    v.keys("<C-w>h");
    expect(here(s)).toBe(1);
    // the first time nothing takes it (a beep), the second the tree does
    v.keys("<C-w>h");
    expect(v.engine.lastFailed).toBe(true);
    expect(edges).toEqual(["right", "left"]);
    v.keys("<C-w>h");
    expect(edges).toEqual(["right", "left", "left"]);
    expect(v.engine.lastFailed).toBe(false);
    expect(here(s)).toBe(1);
  });

  it("run once with N cursors", () => {
    const s = sized(grid());
    const v = vim("a|b‖c", { session: s });
    v.keys("<C-w>h");
    expect(here(s)).toBe(1);
    expect(v.cursors.cursors).toHaveLength(2);
  });
});

describe("CTRL-W + - _ < > |", () => {
  function stacked(): SessionStore {
    let session = must(openPath(must(emptySession("/work")), { path: "a" }));
    session = must(splitWindow(session, { side: "above" }));
    return sized(session);
  }

  it("+ - change the height by count lines, _ sets it", () => {
    const s = stacked();
    const v = vim("a‖bc", { session: s });
    expect(rect(s)?.height).toBe(12);
    v.keys("<C-w>+");
    expect(rect(s)?.height).toBe(13);
    v.keys("3<C-w>-");
    expect(rect(s)?.height).toBe(10);
    v.keys("5<C-w>_");
    // five lines of text and the status line
    expect(rect(s)?.height).toBe(6);
    v.keys("<C-w>_");
    // as high as it goes: the other keeps one line and its status line
    expect(rect(s)?.height).toBe(22);
    v.keys("<C-w><C-_>");
    expect(rect(s)?.height).toBe(22);
    v.keys("<C-w>=");
    expect(rect(s)?.height).toBe(12);
  });

  it("< > change the width by count columns, | sets it", () => {
    let session = must(openPath(must(emptySession("/work")), { path: "a" }));
    session = must(splitWindow(session, { side: "left" }));
    const s = sized(session);
    const v = vim("a‖bc", { session: s });
    expect(rect(s)?.width).toBe(40);
    v.keys("4<C-w>>");
    expect(rect(s)?.width).toBe(44);
    v.keys("<C-w><lt>");
    expect(rect(s)?.width).toBe(43);
    v.keys("20<C-w>|");
    // twenty columns of text and the separator
    expect(rect(s)?.width).toBe(21);
    v.keys("<C-w>|");
    expect(rect(s)?.width).toBe(78);
  });

  it("a window with no neighbour that way keeps its size", () => {
    const s = stacked();
    const v = vim("a‖bc", { session: s });
    v.keys("5<C-w>>");
    expect(rect(s)?.width).toBe(80);
  });

  it("run once with N cursors", () => {
    const s = stacked();
    const v = vim("a|b‖c", { session: s });
    v.keys("2<C-w>+");
    expect(rect(s)?.height).toBe(14);
    expect(v.cursors.cursors).toHaveLength(2);
  });
});

describe("{N}CTRL-W s v n", () => {
  it("the new window is N lines high or N columns wide", () => {
    const s = sized(must(openPath(must(emptySession("/work")), { path: "a" })));
    const v = vim("a‖bc", { session: s });
    v.keys("3<C-w>s");
    expect(here(s)).toBe(2);
    expect(rect(s)?.height).toBe(4);
    v.keys("10<C-w>v");
    expect(here(s)).toBe(3);
    expect(rect(s)?.width).toBe(11);
    v.keys("2<C-w>n");
    expect(rect(s)?.height).toBe(3);
    expect(currentWindow(s.state).buffer).toBe(2);
  });
});
