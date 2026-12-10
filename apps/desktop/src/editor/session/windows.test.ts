/**
 * Windows and `:q` (`docs/editor.md` "Buffers, windows, tab pages";
 * devhubVim's "Closing a window and quitting").
 */

import { describe, expect, it } from "vitest";
import { noteCursors, setModified, updateBuffer } from "./buffers";
import { windowsOf, type LayoutNode } from "./layout";
import {
  bufferOf,
  currentTabPage,
  currentWindow,
  currentWindowId,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { tabNew } from "./tabs";
import {
  closeWindow,
  exchangeWindow,
  focusWindow,
  goToWindow,
  moveWindowToEdge,
  moveWindowToNewTab,
  onlyWindow,
  quitRefusal,
  resizeWindow,
  rotateWindows,
  splitWindow,
  equalizeWindows,
} from "./windows";

const start = (): Session => emptySession("/work").session;
const AREA = { x: 0, y: 0, width: 100, height: 40 };

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  expect(step.beep).toBeUndefined();
  return step.session;
}

function shape(node: LayoutNode): string {
  if (node.kind === "window") return String(node.window);
  return `${node.kind === "row" ? "row" : "col"}(${node.children.map((c) => shape(c.node)).join(" ")})`;
}

const layout = (s: Session) => shape(currentTabPage(s).layout);

describe("session windows: split", () => {
  it(":sp shows the same buffer above with the same cursors and alternate, made current; :new an empty buffer", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    s = must(openPath(s, { path: "b" }));
    const at = { lineNumber: 3, column: 2 };
    s = noteCursors(s, 1, { cursors: [{ head: at, anchor: at }], primary: 0 });
    const step = splitWindow(s, { side: "above" });
    expect(step.effects).toEqual([{ type: "openWindow", window: 2, from: 1 }]);
    s = must(step);
    expect(layout(s)).toBe("col(2 1)");
    expect(currentWindow(s)).toMatchObject({ id: 2, buffer: 2, alternate: 1 });
    expect(currentWindow(s).cursorsByBuffer.get(2)?.cursors[0].head).toEqual(
      at,
    );
    expect(currentTabPage(s).previous).toBe(1);
    const nw = splitWindow(s, { side: "left", buffer: "new" });
    expect(nw.effects).toEqual([
      { type: "loadBuffer", buffer: 3 },
      { type: "openWindow", window: 3, from: 2 },
    ]);
    s = must(nw);
    expect(layout(s)).toBe("col(row(3 2) 1)");
    expect(currentWindow(s)).toMatchObject({ id: 3, buffer: 3, alternate: 2 });
    expect(bufferOf(s, 3).kind).toBe("untitled");
  });
});

describe("session windows: :q", () => {
  it("closes the window, not the buffer: a modified buffer stays, hidden; the focus goes to the previous window", () => {
    let s = start();
    s = must(splitWindow(s, { side: "below" })); // 2 below 1, current 2
    s = must(splitWindow(s, { side: "below" })); // 3 below 2
    s = must(goToWindow(s, 1));
    s = must(openPath(s, { path: "x" }));
    s = setModified(s, 1, true);
    s = must(goToWindow(s, 3));
    s = must(goToWindow(s, 2));
    const step = closeWindow(s);
    expect(step.effects).toEqual([{ type: "closeWindow", window: 2 }]);
    s = must(step);
    expect(layout(s)).toBe("col(1 3)");
    expect(currentWindowId(s)).toBe(3);
    expect(bufferOf(s, 1)).toMatchObject({ modified: true, loaded: true });
  });

  it("without a previous window the focus goes to the window that gets the space", () => {
    let s = start();
    s = must(splitWindow(s, { side: "below" }));
    s = must(splitWindow(s, { side: "below" }));
    // col(1 2 3), current 3, previous 2; from 2 with no previous
    s = {
      ...s,
      tabPages: [{ ...currentTabPage(s), current: 2, previous: undefined }],
    };
    expect(currentWindowId(must(closeWindow(s)))).toBe(3);
    s = { ...s, tabPages: [{ ...currentTabPage(s), current: 3 }] };
    expect(currentWindowId(must(closeWindow(s)))).toBe(2);
  });

  it("in the editor's only window: the window stays and its buffer closes, the window on a new empty buffer", () => {
    const s = must(openPath(start(), { path: "a" }));
    const shown = currentWindow(s).buffer;
    const step = closeWindow(s);
    const t = must(step);
    expect(t.windows.size).toBe(1);
    expect(t.tabPages).toHaveLength(1);
    const now = bufferOf(t, currentWindow(t).buffer);
    expect(now.number).not.toBe(shown);
    expect(now).toMatchObject({ kind: "untitled", loaded: true, listed: true });
    // Closed as :bd leaves a buffer: unloaded, unlisted, its number kept.
    expect(bufferOf(t, shown)).toMatchObject({ loaded: false, listed: false });
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: now.number },
      { type: "unloadBuffer", buffer: shown, discard: false },
    ]);
  });

  it("in the only window a modified buffer is not closed (E37 / E162, which the page asks about); :q! drops its changes", () => {
    let s = must(openPath(start(), { path: "a" }));
    const shown = currentWindow(s).buffer;
    s = setModified(s, shown, true);
    const refused = closeWindow(s);
    expect(refused.error).toBe(quitRefusal("a"));
    expect(refused.session).toBe(s);
    expect(refused.effects).toEqual([]);
    const forced = closeWindow(s, { force: true });
    const t = must(forced);
    expect(bufferOf(t, currentWindow(t).buffer).kind).toBe("untitled");
    expect(bufferOf(t, shown)).toMatchObject({
      loaded: false,
      listed: false,
      modified: false,
    });
    expect(forced.effects).toContainEqual({
      type: "unloadBuffer",
      buffer: shown,
      discard: true,
    });
  });

  it("in the only window an empty untitled buffer has nothing to close", () => {
    const s = start();
    const step = closeWindow(s);
    expect(step.error).toBeUndefined();
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([]);
  });

  it("the last window of a tab page closes the tab page; the next one is current, the previous one from the last", () => {
    let s = start();
    s = must(tabNew(s)); // tab 2, window 2
    s = must(tabNew(s)); // tab 3, window 3
    const step = closeWindow(s);
    expect(step.effects).toEqual([{ type: "closeWindow", window: 3 }]);
    s = must(step);
    expect(s.tabPages).toHaveLength(2);
    expect(s.currentTab).toBe(1);
    s = { ...s, currentTab: 0 };
    s = must(closeWindow(s));
    expect(s.tabPages).toHaveLength(1);
    expect(currentWindowId(s)).toBe(2);
  });

  it(":q! drops the buffer's changes only when no window of any tab page shows it", () => {
    let s = start();
    s = must(openPath(s, { path: "a" }));
    s = setModified(s, 1, true);
    s = must(splitWindow(s, { side: "below" }));
    s = must(tabNew(s, { buffer: 1 }));
    s = must(goToWindow(s, 2));
    // windows 1 and 3 still show it
    let step = closeWindow(s, { force: true });
    expect(step.effects).toEqual([{ type: "closeWindow", window: 2 }]);
    s = must(step);
    s = must(goToWindow(s, 3));
    step = closeWindow(s, { force: true });
    expect(step.effects).toEqual([{ type: "closeWindow", window: 3 }]);
    s = must(step);
    // now window 1 alone shows it; another window lets it close
    s = must(splitWindow(s, { side: "below", buffer: "new" }));
    s = must(goToWindow(s, 1));
    step = closeWindow(s, { force: true });
    expect(step.effects).toEqual([
      { type: "unloadBuffer", buffer: 1, discard: true },
      { type: "closeWindow", window: 1 },
    ]);
    expect(bufferOf(step.session, 1)).toMatchObject({
      loaded: false,
      modified: false,
      listed: true,
    });
  });

  it(":only closes the other windows of the tab page; alone it says so", () => {
    let s = start();
    s = must(splitWindow(s, { side: "below" }));
    s = must(splitWindow(s, { side: "right" }));
    s = must(tabNew(s));
    s = must(goToWindow(s, 2));
    const step = onlyWindow(s);
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 1 },
      { type: "closeWindow", window: 3 },
    ]);
    s = must(step);
    expect(layout(s)).toBe("2");
    expect(s.tabPages).toHaveLength(2);
    expect(onlyWindow(s).message).toBe("既にウィンドウは 1 つしかありません");
  });
});

describe("session windows: :q after a write", () => {
  it("a window whose buffer is being written closes once the write has landed", () => {
    let s = must(openPath(emptySession("/work").session, { path: "a" }));
    s = must(splitWindow(s, { side: "below" }));
    s = updateBuffer(s, 1, { writing: true });
    const step = closeWindow(s, { force: true });
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([
      { type: "quitAfterWrites", all: false, window: 2, force: true },
    ]);
  });

  it("the only window waits for the write too, and then closes its buffer", () => {
    let s = must(openPath(emptySession("/work").session, { path: "a" }));
    const shown = currentWindow(s).buffer;
    s = updateBuffer(s, shown, { writing: true });
    const step = closeWindow(s);
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([
      { type: "quitAfterWrites", all: false, window: 1, force: false },
    ]);
    s = updateBuffer(s, shown, { writing: undefined });
    const t = must(closeWindow(s));
    expect(bufferOf(t, shown).loaded).toBe(false);
  });
});

describe("session windows: CTRL-W", () => {
  /** 1 over (2 beside 3), current 1. */
  function three(): Session {
    let s = start();
    s = must(splitWindow(s, { side: "below" }));
    s = must(splitWindow(s, { side: "right" }));
    return must(goToWindow(s, 1));
  }

  it("w W t b p: by Vim's order, round; with a count, that window; p back and forth; a beep without one", () => {
    let s = three();
    expect(layout(s)).toBe("col(1 row(2 3))");
    const to = (step: Step) => currentWindowId(must(step));
    expect(to(focusWindow(s, { to: "next" }))).toBe(2);
    expect(to(focusWindow(s, { to: "previous" }))).toBe(3);
    expect(to(focusWindow(s, { to: "next", count: 3 }))).toBe(3);
    expect(to(focusWindow(s, { to: "next", count: 9 }))).toBe(3);
    expect(to(focusWindow(s, { to: "bottom" }))).toBe(3);
    expect(to(focusWindow(s, { to: "top" }))).toBe(1);
    s = must(focusWindow(s, { to: "bottom" }));
    expect(to(focusWindow(s, { to: "lastAccessed" }))).toBe(1);
    const fresh = start();
    expect(focusWindow(fresh, { to: "lastAccessed" }).beep).toBe(true);
  });

  it("h j k l by the geometry; a beep at the edge", () => {
    const s = three();
    const go = (
      from: Session,
      to: "left" | "down" | "up" | "right",
      at?: number,
    ) => focusWindow(from, { to, area: AREA, at });
    expect(currentWindowId(must(go(s, "down", 80)))).toBe(3);
    expect(currentWindowId(must(go(s, "down", 10)))).toBe(2);
    const two = must(go(s, "down", 10));
    expect(currentWindowId(must(go(two, "right")))).toBe(3);
    expect(currentWindowId(must(go(two, "up")))).toBe(1);
    expect(go(two, "left").beep).toBe(true);
    expect(go(s, "up").beep).toBe(true);
  });

  it("x exchanges with the next window and the cursor stays in place; r rotates; H J K L; T to a new tab page", () => {
    let s = start();
    s = must(splitWindow(s, { side: "below" }));
    s = must(splitWindow(s, { side: "below" }));
    s = must(goToWindow(s, 1)); // col(1 2 3)
    let x = must(exchangeWindow(s));
    expect(layout(x)).toBe("col(2 1 3)");
    expect(currentWindowId(x)).toBe(2);
    x = must(rotateWindows(s, { downwards: true }));
    expect(layout(x)).toBe("col(3 1 2)");
    expect(currentWindowId(x)).toBe(1);
    x = must(moveWindowToEdge(s, "left"));
    expect(layout(x)).toBe("row(1 col(2 3))");
    const t = moveWindowToNewTab(s);
    expect(t.effects).toEqual([]);
    x = must(t);
    expect(x.tabPages.map((p) => windowsOf(p.layout))).toEqual([[2, 3], [1]]);
    expect(x.currentTab).toBe(1);
    expect(currentWindowId(x)).toBe(1);
    expect(moveWindowToNewTab(x).message).toBe(
      "既にウィンドウは 1 つしかありません",
    );
  });

  it("+ - _ = resize in the page's units, and equalise again", () => {
    let s = start();
    s = must(splitWindow(s, { side: "below" }));
    const heights = (from: Session) => {
      const l = currentTabPage(from).layout;
      return l.kind === "window" ? [] : l.children.map((c) => c.size);
    };
    s = must(
      resizeWindow(s, { dimension: "height", change: { by: 10 }, area: AREA }),
    );
    // the new window below is current
    expect(heights(s)).toEqual([10, 30]);
    s = must(
      resizeWindow(s, {
        dimension: "height",
        change: { to: Infinity },
        area: AREA,
        min: 2,
      }),
    );
    expect(heights(s)).toEqual([2, 38]);
    s = must(equalizeWindows(s));
    expect(heights(s)).toEqual([1, 1]);
  });
});
