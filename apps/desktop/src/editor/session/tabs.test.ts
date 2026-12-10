/**
 * Ported from devhubVim's `vimTabPages.test.ts` ("the list"), as model
 * tests, plus the operations on a session.
 */

import { describe, expect, it } from "vitest";
import { setModified } from "./buffers";
import { windowsOf } from "./layout";
import {
  currentWindow,
  currentWindowId,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import {
  afterClosing,
  listTabs,
  nextTab,
  nextTabPage,
  previousTab,
  previousTabPage,
  tabClose,
  tabLabel,
  tabMove,
  tabMoveFrom,
  unsavedIn,
  tabMoveTarget,
  tabNew,
  tabOnly,
  tabPageIndex,
} from "./tabs";
import { splitWindow } from "./windows";

const start = (): Session => emptySession("/work").session;

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  expect(step.beep).toBeUndefined();
  return step.session;
}

/** Three tab pages on a, b, c; the first current. */
function abc(): Session {
  let s = must(openPath(start(), { path: "a" }));
  s = must(openPath(s, { path: "b", tab: true }));
  s = must(openPath(s, { path: "c", tab: true }));
  return { ...s, currentTab: 0 };
}

const labels = (s: Session) => s.tabPages.map((t) => tabLabel(s, t));

describe("session tab pages: numbers", () => {
  it("gt / {count}gt / gT / {count}gT as Vim: wrap, and a page that is not there is nothing", () => {
    expect(nextTabPage(undefined, 0, 3)).toBe(1);
    expect(nextTabPage(undefined, 2, 3)).toBe(0);
    expect(nextTabPage(0, 2, 3)).toBe(0);
    expect(nextTabPage(3, 0, 3)).toBe(2);
    expect(nextTabPage(1, 2, 3)).toBe(0);
    expect(nextTabPage(4, 0, 3)).toBeUndefined();
    expect(previousTabPage(undefined, 0, 3)).toBe(2);
    expect(previousTabPage(1, 2, 3)).toBe(1);
    expect(previousTabPage(5, 0, 3)).toBe(1);
  });

  it("page numbers: N, $, +N, -N, + and -; E474 for none", () => {
    expect(tabPageIndex("", 1, 3)).toBeUndefined();
    expect(tabPageIndex("2", 0, 3)).toBe(1);
    expect(tabPageIndex("0", 2, 3)).toBe(0);
    expect(tabPageIndex("$", 0, 3)).toBe(2);
    expect(tabPageIndex("+", 0, 3)).toBe(1);
    expect(tabPageIndex("+2", 0, 3)).toBe(2);
    expect(tabPageIndex("-1", 2, 3)).toBe(1);
    expect(tabPageIndex("-", 2, 3)).toBe(1);
    const e474 = { error: "E474: 引数が正しくありません" };
    expect(tabPageIndex("4", 0, 3)).toEqual(e474);
    expect(tabPageIndex("+3", 0, 3)).toEqual(e474);
    expect(tabPageIndex("x", 0, 3)).toEqual(e474);
  });

  it(":tabmove as Vim: after page N, 0 first, none or $ last, +N / -N relative", () => {
    // [A B C D], current A
    expect(tabMoveTarget("", 0, 4)).toBe(3);
    expect(tabMoveTarget("$", 0, 4)).toBe(3);
    expect(tabMoveTarget("2", 0, 4)).toBe(1); // after B: B A C D
    expect(tabMoveTarget("0", 3, 4)).toBe(0);
    expect(tabMoveTarget("1", 3, 4)).toBe(1); // after A: A D B C
    expect(tabMoveTarget("9", 1, 4)).toBe(3);
    expect(tabMoveTarget("+1", 1, 4)).toBe(2);
    expect(tabMoveTarget("-", 1, 4)).toBe(0);
    expect(tabMoveTarget("+3", 1, 4)).toEqual({
      error: "E474: 引数が正しくありません",
    });
    const moved = must(tabMove(abc(), 2));
    expect(labels(moved)).toEqual(["b", "c", "a"]);
    expect(moved.currentTab).toBe(2);
  });

  it("a dragged tab moves its page; the current page stays current", () => {
    let moved = must(tabMoveFrom(abc(), 2, 0));
    expect(labels(moved)).toEqual(["c", "a", "b"]);
    expect(moved.currentTab).toBe(1);
    moved = must(tabMoveFrom(abc(), 0, 2));
    expect(labels(moved)).toEqual(["b", "c", "a"]);
    expect(moved.currentTab).toBe(2);
    expect(labels(must(tabMoveFrom(abc(), 1, 9)))).toEqual(["a", "c", "b"]);
  });

  it("a page's unsaved buffers are the modified ones no other page shows", () => {
    let s = abc();
    const b = s.windows.get(s.tabPages[1].current)?.buffer ?? 0;
    const a = s.windows.get(s.tabPages[0].current)?.buffer ?? 0;
    expect(unsavedIn(s, 1)).toEqual([]);
    s = setModified(s, b, true);
    expect(unsavedIn(s, 1)).toEqual([b]);
    s = setModified(s, a, true);
    expect(unsavedIn(s, 1)).toEqual([b]);
    // shown in another page too: closing this one hides nothing
    s = must(splitWindow({ ...s, currentTab: 2 }, { side: "left", buffer: b }));
    expect(unsavedIn(s, 1)).toEqual([]);
  });

  it("closing the current page goes to the next one, or the previous from the last", () => {
    expect(afterClosing(0, 3)).toBe(1);
    expect(afterClosing(1, 3)).toBe(2);
    expect(afterClosing(2, 3)).toBe(1);
  });
});

describe("session tab pages: operations", () => {
  it(":tabnew: after the current page, one window on a new empty buffer; :0tabnew first", () => {
    let s = abc();
    const step = tabNew(s);
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: 4 },
      { type: "openWindow", window: 4, from: 1 },
    ]);
    s = must(step);
    expect(labels(s)).toEqual(["a", "[無名]", "b", "c"]);
    expect(s.currentTab).toBe(1);
    expect(currentWindow(s)).toMatchObject({ buffer: 4, alternate: 1 });
    s = must(tabNew(s, { at: 0 }));
    expect(s.currentTab).toBe(0);
    expect(s.tabPages).toHaveLength(5);
  });

  it("gt gT go round; {N}gt past the last beeps", () => {
    const s = abc();
    expect(must(nextTab(s, undefined)).currentTab).toBe(1);
    expect(must(nextTab(s, 3)).currentTab).toBe(2);
    expect(nextTab(s, 4).beep).toBe(true);
    expect(must(previousTab(s, undefined)).currentTab).toBe(2);
  });

  it(":tabc closes the page and its windows, its buffers stay (modified or not); E784 for the last", () => {
    let s = abc();
    s = must(splitWindow(s, { side: "below" }));
    s = setModified(s, 1, true);
    const step = tabClose(s);
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 1 },
      { type: "closeWindow", window: 4 },
    ]);
    s = must(step);
    expect(labels(s)).toEqual(["b", "c"]);
    expect(s.currentTab).toBe(0);
    expect(s.buffers.get(1)).toMatchObject({ modified: true, loaded: true });
    s = must(tabClose(s, { index: 1 }));
    expect(tabClose(s).error).toBe(
      "E784: 最後のタブページを閉じることはできません",
    );
  });

  it(":tabo keeps one page", () => {
    const s = must(tabOnly({ ...abc(), currentTab: 1 }));
    expect(labels(s)).toEqual(["b"]);
    expect(currentWindowId(s)).toBe(2);
    expect(tabOnly(s).message).toBe("既にタブページは 1 つしかありません");
  });

  it(":tabs lists the pages and their windows: > the current window, + a modified buffer", () => {
    let s = abc();
    s = must(splitWindow(s, { side: "below", buffer: 3 }));
    s = setModified(s, 2, true);
    expect(listTabs(s)).toEqual([
      "タブページ 1",
      "    a",
      ">   c",
      "タブページ 2",
      " +  b",
      "タブページ 3",
      "    c",
    ]);
    expect(windowsOf(s.tabPages[0].layout)).toEqual([1, 4]);
  });
});
