/**
 * `:qa` (`docs/editor.md`, "The master's decisions"), with devhubVim's "what stops a quit"
 * ported (Neovim's check_changed_any).
 */

import { describe, expect, it } from "vitest";
import { deleteBuffers, setModified, updateBuffer } from "./buffers";
import {
  bufferOf,
  currentWindow,
  currentWindowId,
  emptySession,
  type Session,
  type Step,
} from "./model";
import { openPath } from "./open";
import { quitAll, quitBlocker, quitRefusal } from "./quit";
import { tabNew } from "./tabs";
import { goToWindow, splitWindow } from "./windows";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/**
 * Tab 1: windows 1 (a.ts, current) and 2 (b.ts); tab 2: window 3 (c.ts);
 * d.ts (4) and e.ts (5) hidden.
 */
function workspace(): Session {
  let s = emptySession("/work").session;
  s = must(openPath(s, { path: "d.ts" }));
  s = must(openPath(s, { path: "e.ts" }));
  s = must(openPath(s, { path: "a.ts" }));
  s = must(openPath(s, { path: "b.ts", split: "below" }));
  s = must(openPath(s, { path: "c.ts", tab: true }));
  s = must(goToWindow(s, 1));
  return s;
}

describe("session :qa", () => {
  it("what stops it, in Neovim's order: the current buffer, the tab page's windows, the other tab pages', then the hidden ones by number", () => {
    const s = workspace();
    expect([1, 2, 3, 4, 5].map((n) => bufferOf(s, n).path)).toEqual([
      "/work/d.ts",
      "/work/e.ts",
      "/work/a.ts",
      "/work/b.ts",
      "/work/c.ts",
    ]);
    const blocker = (...modified: number[]) =>
      quitBlocker(modified.reduce((t, n) => setModified(t, n, true), s))
        ?.number;
    expect(blocker()).toBeUndefined();
    expect(blocker(1, 2, 3, 4, 5)).toBe(3);
    expect(blocker(1, 2, 4, 5)).toBe(4);
    expect(blocker(1, 2, 5)).toBe(5);
    expect(blocker(2, 1)).toBe(1);
    expect(quitRefusal("src/a.ts")).toBe(
      'E37: No write since last change  E162: No write since last change for buffer "src/a.ts"',
    );
  });

  it("a modified buffer in another tab page's window: that window is made current, with E37/E162", () => {
    const s = setModified(workspace(), 5, true);
    const step = quitAll(s);
    expect(step.error).toBe(quitRefusal("c.ts"));
    expect(step.effects).toEqual([]);
    expect(step.session.currentTab).toBe(1);
    expect(currentWindowId(step.session)).toBe(3);
  });

  it("a hidden modified buffer: shown in the current window, with E37/E162", () => {
    const s = setModified(workspace(), 2, true);
    const step = quitAll(s);
    expect(step.error).toBe(quitRefusal("e.ts"));
    expect(currentWindow(step.session)).toMatchObject({
      id: 1,
      buffer: 2,
      alternate: 3,
    });
    expect(step.effects).toEqual([]);
  });

  it("nothing stops it: an empty editor, every window and buffer gone, numbers carried on", () => {
    const s = must(deleteBuffers(workspace(), { buffers: [1] }));
    const step = quitAll(s);
    expect(step.error).toBeUndefined();
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 1 },
      { type: "closeWindow", window: 2 },
      { type: "closeWindow", window: 3 },
      { type: "unloadBuffer", buffer: 2, discard: false },
      { type: "unloadBuffer", buffer: 3, discard: false },
      { type: "unloadBuffer", buffer: 4, discard: false },
      { type: "unloadBuffer", buffer: 5, discard: false },
      ...[1, 2, 3, 4, 5].map((buffer) => ({ type: "wipeBuffer", buffer })),
      { type: "loadBuffer", buffer: 6 },
      { type: "openWindow", window: 4 },
    ]);
    const e = step.session;
    expect(e.tabPages).toHaveLength(1);
    expect([...e.windows.keys()]).toEqual([4]);
    expect([...e.buffers.values()]).toEqual([
      {
        number: 6,
        kind: "untitled",
        listed: true,
        loaded: true,
        modified: false,
      },
    ]);
    expect(currentWindow(e).alternate).toBeUndefined();
  });

  it(":qa! drops every change, a hidden modified buffer's included, and never stops", () => {
    let s = setModified(workspace(), 2, true);
    s = setModified(s, 3, true);
    const step = quitAll(s, { force: true });
    expect(step.error).toBeUndefined();
    expect(step.effects).toContainEqual({
      type: "unloadBuffer",
      buffer: 2,
      discard: true,
    });
    expect(step.effects).toContainEqual({
      type: "unloadBuffer",
      buffer: 3,
      discard: true,
    });
    expect(step.session.windows.size).toBe(1);
  });

  it("the empty editor of :qa can be split and quit like any other", () => {
    let s = must(quitAll(workspace()));
    s = must(splitWindow(s, { side: "below" }));
    s = must(tabNew(s));
    expect(must(quitAll(s)).next).toEqual({ buffer: 9, window: 8, tab: 6 });
  });
});

describe("session :qa after a write", () => {
  it("a buffer being written makes the quit wait for the write (it does not stop on its modified)", () => {
    let s = workspace();
    s = setModified(s, 1, true);
    s = updateBuffer(s, 1, { writing: true });
    const step = quitAll(s);
    expect(step.error).toBeUndefined();
    expect(step.session).toBe(s);
    expect(step.effects).toEqual([
      { type: "quitAfterWrites", all: true, force: false },
    ]);
    expect(quitAll(s, { force: true }).effects).toEqual([
      { type: "quitAfterWrites", all: true, force: true },
    ]);
  });

  it("a modified buffer nothing is writing still stops it", () => {
    let s = workspace();
    s = setModified(s, 1, true);
    expect(quitAll(s).error).toContain("E162");
  });
});
