/** Opening files where Wave P's pickers, the file tree and `:e` `:sp` `:tabe` ask. */

import { describe, expect, it } from "vitest";
import { setModified } from "./buffers";
import { windowsOf } from "./layout";
import {
  bufferOf,
  cursorsFor,
  currentTabPage,
  currentWindow,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";

const start = (): Session => emptySession("/work").session;

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

describe("session openPath", () => {
  it("the empty [No Name] buffer takes the first file: same number, reloaded", () => {
    const step = openPath(start(), { path: "src/a.ts" });
    expect(step.effects).toEqual([
      { type: "unloadBuffer", buffer: 1, discard: false },
      { type: "loadBuffer", buffer: 1 },
    ]);
    expect(bufferOf(step.session, 1)).toMatchObject({
      kind: "file",
      path: "/work/src/a.ts",
    });
    expect(step.session.buffers.size).toBe(1);
  });

  it("a [No Name] buffer with text (modified) is kept; the file is a new buffer, the old one the alternate", () => {
    const s = setModified(start(), 1, true);
    const step = openPath(s, { path: "a" });
    expect(step.effects).toEqual([{ type: "loadBuffer", buffer: 2 }]);
    expect(currentWindow(step.session)).toMatchObject({
      buffer: 2,
      alternate: 1,
    });
  });

  it("<CR> in the current window, <C-x> a split below, <C-v> one beside, a tab page; at a line", () => {
    let s = must(openPath(start(), { path: "a" }));
    s = must(openPath(s, { path: "b", split: "below" }));
    expect(windowsOf(currentTabPage(s).layout)).toEqual([1, 2]);
    expect(currentWindow(s)).toMatchObject({ id: 2, buffer: 2, alternate: 1 });
    const at = { lineNumber: 40, column: 3 };
    s = must(openPath(s, { path: "c", split: "right", at }));
    expect(currentWindow(s)).toMatchObject({ id: 3, buffer: 3 });
    expect(cursorsFor(s, 3)).toEqual({
      cursors: [{ head: at, anchor: at }],
      primary: 0,
    });
    expect(bufferOf(s, 3).lastCursor).toEqual(at);
    s = must(openPath(s, { path: "a", tab: true }));
    expect(s.tabPages).toHaveLength(2);
    expect(currentWindow(s)).toMatchObject({ buffer: 1, alternate: 3 });
    // an already loaded buffer is not loaded again
    expect(openPath(s, { path: "/work/b", split: "above" }).effects).toEqual([
      { type: "openWindow", window: 5, from: 4 },
    ]);
  });

  it("in another window than the current one, the cursor goes in that window", () => {
    let s = must(openPath(start(), { path: "a" }));
    s = must(openPath(s, { path: "b", split: "below" }));
    const at = { lineNumber: 2, column: 1 };
    s = must(openPath(s, { path: "c", window: 1, at }));
    expect(s.windows.get(1)).toMatchObject({ buffer: 3, alternate: 1 });
    expect(cursorsFor(s, 1)?.cursors[0].head).toEqual(at);
    expect(currentWindow(s).id).toBe(2);
  });
});

describe("openPath's at", () => {
  it("is a placeCursor effect too, for the window that already shows the file", () => {
    let s = emptySession("/work").session;
    s = openPath(s, { path: "a" }).session;
    const at = { lineNumber: 4, column: 2 };
    const step = openPath(s, { path: "a", at });
    expect(step.effects).toEqual([{ type: "placeCursor", window: 1, at }]);
  });
});
