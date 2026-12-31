import { oneCaret } from "../core/types";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { noteCursors, updateBuffer } from "./buffers";
import { setModified } from "./session.testKit";
import {
  bufferOf,
  currentWindow,
  emptySession,
  withBuffer,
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
import { must, oneWindow, splitWords, aWindow } from "../core/tree.testKit";

const AT = { lineNumber: 3, column: 2 };

describe("session windows: made for a place (the Editor's port)", () => {
  it("a window on a new empty buffer when nothing is named, not current until the tree says", () => {
    const made = openWindow(emptySession("/work").session, aWindow(1), {});
    expect(made.effects).toEqual([
      { type: "loadBuffer", bufferId: 1 },
      { type: "openWindow", windowId: aWindow(1) },
    ]);
    const s = must(made);
    expect(s.current).toBeUndefined();
    expect(bufferOf(s, 1)).toMatchObject({ kind: "untitled", loaded: true });
  });

  it("split from a window: its buffer, cursors and alternate, its view state (the effect's `from`)", () => {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = noteCursors(s, aWindow(1), oneCaret(AT));
    const made = openWindow(s, aWindow(2), { from: aWindow(1) });
    expect(made.effects).toEqual([
      { type: "openWindow", windowId: aWindow(2), from: aWindow(1) },
    ]);
    const t = must(made);
    expect(t.windows.get(aWindow(2))).toMatchObject({
      bufferId: 2,
      alternate: 1,
    });
    expect(
      t.windows.get(aWindow(2))?.cursorsByBuffer.get(2)?.cursors[0].head,
    ).toEqual(AT);
    expect(t.current).toBe(aWindow(1));
  });

  it("on a named buffer: loaded and listed, the window it was split from its alternate", () => {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = withBuffer(s, { ...bufferOf(s, 1), listed: false });
    const made = openWindow(s, aWindow(2), {
      on: { kind: "buffer", bufferId: 1 },
      from: aWindow(1),
    });
    const t = must(made);
    expect(t.windows.get(aWindow(2))).toMatchObject({
      bufferId: 1,
      alternate: 2,
    });
    expect(bufferOf(t, 1).listed).toBe(true);
  });
});

describe("session windows: what is asked of the tree", () => {
  it(":sp :vs :new: a split of the window's place, on its buffer or a new one, with the keyboard and the size", () => {
    const s = oneWindow();
    expect(splitWindow(s, { side: "up" }).effects).toEqual([
      {
        type: "pane",
        words: splitWords("up", 1),
      },
    ]);
    const fresh = splitWindow(s, {
      side: "left",
      on: { kind: "new" },
      size: 12,
    });
    expect(fresh.effects).toEqual([
      { type: "loadBuffer", bufferId: 2 },
      {
        type: "pane",
        words: splitWords("left", 2, ["--focus", "--size", "12"]),
      },
    ]);
    expect(
      splitWindow(s, { side: "right", focus: false }).effects[0],
    ).toMatchObject({ words: expect.not.arrayContaining(["--focus"]) });
  });

  it(":tabnew: a new tab of the tree with a window on a new buffer", () => {
    expect(tabWindow(oneWindow(), { on: { kind: "new" } }).effects).toEqual([
      { type: "loadBuffer", bufferId: 2 },
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "2", "--focus"],
      },
    ]);
  });

  it(":q :q! :on: the place closed through the one close rule; a write on its way first", () => {
    let s = oneWindow();
    expect(closeWindow(s).effects).toEqual([
      { type: "pane", words: ["close", `editor:${aWindow(1)}`, "--top"] },
    ]);
    expect(closeWindow(s, { force: true }).effects).toEqual([
      {
        type: "pane",
        words: ["close", `editor:${aWindow(1)}`, "--top", "--force"],
      },
    ]);
    s = updateBuffer(s, 1, { writing: true });
    expect(closeWindow(s).effects).toEqual([
      {
        type: "afterWrites",
        then: { kind: "closeWindow", windowId: aWindow(1), force: false },
      },
    ]);
  });

  it("the keyboard: to a window (its place told, or not when the tree said it), CTRL-W's targets and directions", () => {
    const s = must(openWindow(oneWindow(), aWindow(2), { from: aWindow(1) }));
    expect(goToWindow(s, aWindow(2)).effects).toEqual([
      { type: "pane", words: ["focus", `editor:${aWindow(2)}`] },
    ]);
    const quiet = goToWindow(s, aWindow(2), { place: false });
    expect(quiet.effects).toEqual([]);
    expect(currentWindow(must(quiet)).id).toBe(aWindow(2));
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
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = setModified(s, 1, true);
    s = must(openWindow(s, aWindow(2), { on: { kind: "new" } }));
    const step = closeWindows(s, [aWindow(1)], false);
    expect(step.effects).toEqual([
      { type: "closeWindow", windowId: aWindow(1) },
    ]);
    const t = must(step);
    expect([...t.windows.keys()]).toEqual([aWindow(2)]);
    expect(t.current).toBeUndefined();
    expect(bufferOf(t, 1)).toMatchObject({
      loaded: true,
      text: { modified: true },
    });
  });

  it("forced (`:q!`): a modified buffer no window shows any more drops its changes; one still shown keeps them", () => {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = setModified(s, 1, true);
    s = must(openWindow(s, aWindow(2), { from: aWindow(1) })); // 2 on a too
    let step = closeWindows(s, [aWindow(2)], true);
    expect(step.effects).toEqual([
      { type: "closeWindow", windowId: aWindow(2) },
    ]);
    expect(isModified(bufferOf(must(step), 1))).toBe(true);
    step = closeWindows(s, [aWindow(1), aWindow(2)], true);
    expect(step.effects).toEqual([
      { type: "closeWindow", windowId: aWindow(1) },
      { type: "closeWindow", windowId: aWindow(2) },
      { type: "unloadBuffer", bufferId: 1, discard: true },
    ]);
    expect(bufferOf(must(step), 1)).toMatchObject({
      loaded: false,
      text: undefined,
    });
    expect(must(step).windows.size).toBe(0);
  });

  it("a window it does not have is no effect", () => {
    const s = oneWindow();
    expect(closeWindows(s, [aWindow(9)], true).effects).toEqual([]);
  });
});
