/**
 * Windows as the subjects of the tree's places (`docs/editor.md` "Buffers,
 * windows, tab pages"): the session
 * keeps each window's buffer, alternate and cursors; where it is and which
 * one has the keyboard are the tree's, asked for by `pane` effects.
 */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { noteCursors, updateBuffer } from "./buffers";
import { setModified } from "./session.testKit";
import {
  bufferOf,
  currentWindow,
  emptySession,
  withBuffer,
  type Session,
  type SessionStep,
  isModified,
} from "./model";
import { openPath } from "./open";
import {
  closeWindow,
  closeWindows,
  focusPane,
  goToWindow,
  openWindow,
  paneCommand,
  splitWindow,
  tabWindow,
} from "./windows";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  expect(step.beep).toBeUndefined();
  return step.session;
}

/** A session whose window 1, made for a place, has the keyboard. */
function one(): Session {
  const made = openWindow(emptySession("/work").session, {});
  return must(goToWindow(must(made.step), made.window, { place: false }));
}

const AT = { lineNumber: 3, column: 2 };

describe("session windows: made for a place (the Editor's port)", () => {
  it("a window on a new empty buffer when nothing is named, not current until the tree says", () => {
    const made = openWindow(emptySession("/work").session, {});
    expect(made.window).toBe(1);
    expect(made.step.effects).toEqual([
      { type: "loadBuffer", buffer: 1 },
      { type: "openWindow", window: 1 },
    ]);
    const s = must(made.step);
    expect(s.current).toBeUndefined();
    expect(bufferOf(s, 1)).toMatchObject({ kind: "untitled", loaded: true });
  });

  it("split from a window: its buffer, cursors and alternate, its view state (the effect's `from`)", () => {
    let s = must(openPath(one(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = noteCursors(s, 1, {
      cursors: [{ head: AT, anchor: AT }],
      primary: 0,
    });
    const made = openWindow(s, { from: 1 });
    expect(made.step.effects).toEqual([
      { type: "openWindow", window: 2, from: 1 },
    ]);
    const t = must(made.step);
    expect(t.windows.get(2)).toMatchObject({ buffer: 2, alternate: 1 });
    expect(t.windows.get(2)?.cursorsByBuffer.get(2)?.cursors[0].head).toEqual(
      AT,
    );
    expect(t.current).toBe(1);
  });

  it("on a named buffer: loaded and listed, the window it was split from its alternate", () => {
    let s = must(openPath(one(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = withBuffer(s, { ...bufferOf(s, 1), listed: false });
    const made = openWindow(s, { buffer: 1, from: 1 });
    const t = must(made.step);
    expect(t.windows.get(2)).toMatchObject({ buffer: 1, alternate: 2 });
    expect(bufferOf(t, 1).listed).toBe(true);
  });
});

describe("session windows: what is asked of the tree", () => {
  it(":sp :vs :new: a split of the window's place, on its buffer or a new one, with the keyboard and the size", () => {
    const s = one();
    expect(splitWindow(s, { side: "above" }).effects).toEqual([
      {
        type: "pane",
        words: [
          "split",
          "up",
          "--of",
          "editor:1",
          "--kind",
          "editor",
          "--buffer",
          "1",
          "--focus",
        ],
      },
    ]);
    const fresh = splitWindow(s, { side: "left", buffer: "new", size: 12 });
    expect(fresh.effects).toEqual([
      { type: "loadBuffer", buffer: 2 },
      {
        type: "pane",
        words: [
          "split",
          "left",
          "--of",
          "editor:1",
          "--kind",
          "editor",
          "--buffer",
          "2",
          "--focus",
          "--size",
          "12",
        ],
      },
    ]);
    expect(
      splitWindow(s, { side: "right", focus: false }).effects[0],
    ).toMatchObject({ words: expect.not.arrayContaining(["--focus"]) });
  });

  it(":tabnew: a new tab of the tree with a window on a new buffer", () => {
    expect(tabWindow(one(), { buffer: "new" }).effects).toEqual([
      { type: "loadBuffer", buffer: 2 },
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "2", "--focus"],
      },
    ]);
  });

  it(":q :q! :on: the place closed through the one close rule; a write on its way first", () => {
    let s = one();
    expect(closeWindow(s).effects).toEqual([
      { type: "pane", words: ["close", "editor:1", "--top"] },
    ]);
    expect(closeWindow(s, { force: true }).effects).toEqual([
      { type: "pane", words: ["close", "editor:1", "--top", "--force"] },
    ]);
    s = updateBuffer(s, 1, { writing: true });
    expect(closeWindow(s).effects).toEqual([
      { type: "quitAfterWrites", all: false, window: 1, force: false },
    ]);
  });

  it("the keyboard: to a window (its place told, or not when the tree said it), CTRL-W's targets and directions", () => {
    const s = must(openWindow(one(), { from: 1 }).step);
    expect(goToWindow(s, 2).effects).toEqual([
      { type: "pane", words: ["focus", "editor:2"] },
    ]);
    const quiet = goToWindow(s, 2, { place: false });
    expect(quiet.effects).toEqual([]);
    expect(currentWindow(must(quiet)).id).toBe(2);
    expect(focusPane(s, "back").effects).toEqual([
      { type: "pane", words: ["focus", "back"] },
    ]);
    expect(focusPane(s, "left").effects).toEqual([
      { type: "pane", words: ["go", "left"] },
    ]);
    expect(paneCommand(s, "equalize").effects).toEqual([
      { type: "pane", words: ["equalize"] },
    ]);
  });
});

describe("session windows: ended with their places", () => {
  it("the windows go and their buffers stay, hidden and modified; a closed current window leaves none current", () => {
    let s = must(openPath(one(), { file: machineFile("a") }));
    s = setModified(s, 1, true);
    s = must(openWindow(s, { buffer: "new" }).step);
    const step = closeWindows(s, [1], false);
    expect(step.effects).toEqual([{ type: "closeWindow", window: 1 }]);
    const t = must(step);
    expect([...t.windows.keys()]).toEqual([2]);
    expect(t.current).toBeUndefined();
    expect(bufferOf(t, 1)).toMatchObject({
      loaded: true,
      text: { modified: true },
    });
  });

  it("forced (`:q!`): a modified buffer no window shows any more drops its changes; one still shown keeps them", () => {
    let s = must(openPath(one(), { file: machineFile("a") }));
    s = setModified(s, 1, true);
    s = must(openWindow(s, { from: 1 }).step); // 2 on a too
    let step = closeWindows(s, [2], true);
    expect(step.effects).toEqual([{ type: "closeWindow", window: 2 }]);
    expect(isModified(bufferOf(must(step), 1))).toBe(true);
    step = closeWindows(s, [1, 2], true);
    expect(step.effects).toEqual([
      { type: "closeWindow", window: 1 },
      { type: "closeWindow", window: 2 },
      { type: "unloadBuffer", buffer: 1, discard: true },
    ]);
    expect(bufferOf(must(step), 1)).toMatchObject({
      loaded: false,
      text: undefined,
    });
    expect(must(step).windows.size).toBe(0);
  });

  it("a window it does not have is no effect", () => {
    const s = one();
    expect(closeWindows(s, [9], true).effects).toEqual([]);
  });
});
