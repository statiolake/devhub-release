/** Opening files where Wave P's pickers, the file tree and `:e` `:sp` `:tabe` ask. */

import { describe, expect, it } from "vitest";
import { setModified } from "./buffers";
import { oneWindow } from "../core/testing/tree";
import {
  bufferOf,
  cursorsFor,
  currentWindow,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { goToWindow, openWindow } from "./windows";

const start = (): Session => oneWindow();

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

  it("<CR> in the current window, <C-x> a split below, <C-v> one beside, a new tab; at a line", () => {
    let s = must(openPath(start(), { path: "a" }));
    const below = openPath(s, { path: "b", split: "below" });
    s = must(below);
    expect(below.effects).toEqual([
      { type: "loadBuffer", buffer: 2 },
      {
        type: "pane",
        words: [
          "split",
          "down",
          "--of",
          "editor:1",
          "--kind",
          "editor",
          "--buffer",
          "2",
          "--focus",
        ],
      },
    ]);
    // The window is the tree's to make; the cursor it starts at is noted.
    const at = { lineNumber: 40, column: 3 };
    s = must(openPath(s, { path: "c", split: "right", at }));
    expect(s.windows.get(1)?.cursorsByBuffer.get(3)).toEqual({
      cursors: [{ head: at, anchor: at }],
      primary: 0,
    });
    expect(bufferOf(s, 3).lastCursor).toEqual(at);
    const tab = openPath(s, { path: "b", tab: true });
    // an already loaded buffer is not loaded again
    expect(tab.effects).toEqual([
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "2", "--focus"],
      },
    ]);
  });

  it("with no window current, a new tab", () => {
    const step = openPath(emptySession("/work").session, { path: "a" });
    expect(step.effects).toEqual([
      { type: "loadBuffer", buffer: 1 },
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "1", "--focus"],
      },
    ]);
  });

  it("in another window than the current one, the cursor goes in that window", () => {
    let s = must(openPath(start(), { path: "a" }));
    const made = openWindow(s, { from: 1 });
    s = must(goToWindow(must(made.step), made.window, { place: false }));
    s = must(openPath(s, { path: "b" }));
    const at = { lineNumber: 2, column: 1 };
    s = must(openPath(s, { path: "c", window: 1, at }));
    expect(s.windows.get(1)).toMatchObject({ buffer: 3, alternate: 1 });
    expect(cursorsFor(s, 1)?.cursors[0].head).toEqual(at);
    expect(currentWindow(s).id).toBe(2);
  });
});

describe("openPath's at", () => {
  it("is a placeCursor effect too, for the window that already shows the file", () => {
    let s = start();
    s = openPath(s, { path: "a" }).session;
    const at = { lineNumber: 4, column: 2 };
    const step = openPath(s, { path: "a", at });
    expect(step.effects).toEqual([{ type: "placeCursor", window: 1, at }]);
  });
});
