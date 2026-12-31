import { oneCaret } from "../core/types";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { setModified } from "./session.testKit";
import {
  must,
  oneWindow,
  madeWindow,
  splitWords,
  splits,
  aWindow,
} from "../core/tree.testKit";
import {
  bufferOf,
  cursorsFor,
  currentWindow,
  emptySession,
  type Session,
  type SessionStep,
} from "./model";
import { openChosen, openPath } from "./open";

const start = (): Session => oneWindow();

/** Window 1 on `a`, window 2 on `b`, current. */
function two(): Session {
  let s = must(openPath(start(), { file: machineFile("a") }));
  s = madeWindow(s, { from: aWindow(1) });
  return must(openPath(s, { file: machineFile("b") }));
}

describe("session openPath", () => {
  it("the empty [無名] buffer takes the first file: same number, reloaded", () => {
    const step = openPath(start(), { file: machineFile("src/a.ts") });
    expect(step.effects).toEqual([
      { type: "unloadBuffer", bufferId: 1, discard: false },
      { type: "loadBuffer", bufferId: 1 },
    ]);
    expect(bufferOf(step.session, 1)).toMatchObject({
      kind: "file",
      file: machineFile("/work/src/a.ts"),
    });
    expect(step.session.buffers.size).toBe(1);
  });

  it("a [無名] buffer with text (modified) is kept; the file is a new buffer, the old one the alternate", () => {
    const s = setModified(start(), 1, true);
    const step = openPath(s, { file: machineFile("a") });
    expect(step.effects).toEqual([{ type: "loadBuffer", bufferId: 2 }]);
    expect(currentWindow(step.session)).toMatchObject({
      bufferId: 2,
      alternate: 1,
    });
  });

  it("<CR> in the current window, <C-x> a split below, <C-v> one beside, a new tab; at a line", () => {
    let s = must(openPath(start(), { file: machineFile("a") }));
    const below = openPath(s, { file: machineFile("b"), split: "down" });
    s = must(below);
    expect(below.effects).toEqual([
      { type: "loadBuffer", bufferId: 2 },
      {
        type: "pane",
        words: splitWords("down", 2),
      },
    ]);
    // The window is the tree's to make; the cursor it starts at is noted.
    const at = { lineNumber: 40, column: 3 };
    s = must(openPath(s, { file: machineFile("c"), split: "right", at }));
    expect(s.windows.get(aWindow(1))?.cursorsByBuffer.get(3)).toEqual(
      oneCaret(at),
    );
    expect(bufferOf(s, 3).lastCursor).toEqual(at);
    const tab = openPath(s, { file: machineFile("b"), tab: true });
    // an already loaded buffer is not loaded again
    expect(tab.effects).toEqual([
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "2", "--focus"],
      },
    ]);
  });

  it("with no window current, a new tab", () => {
    const step = openPath(emptySession("/work").session, {
      file: machineFile("a"),
    });
    expect(step.effects).toEqual([
      { type: "loadBuffer", bufferId: 1 },
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "1", "--focus"],
      },
    ]);
  });

  it("in another window than the current one, the cursor goes in that window", () => {
    let s = must(openPath(start(), { file: machineFile("a") }));
    s = madeWindow(s, { from: aWindow(1) });
    s = must(openPath(s, { file: machineFile("b") }));
    const at = { lineNumber: 2, column: 1 };
    s = must(openPath(s, { file: machineFile("c"), windowId: aWindow(1), at }));
    expect(s.windows.get(aWindow(1))).toMatchObject({
      bufferId: 3,
      alternate: 1,
    });
    expect(cursorsFor(s, aWindow(1))?.cursors[0].head).toEqual(at);
    expect(currentWindow(s).id).toBe(aWindow(2));
  });
});

describe("openPath's at", () => {
  it("is a placeCursor effect too, for the window that already shows the file", () => {
    let s = start();
    s = openPath(s, { file: machineFile("a") }).session;
    const at = { lineNumber: 4, column: 2 };
    const step = openPath(s, { file: machineFile("a"), at });
    expect(step.effects).toEqual([
      { type: "placeCursor", bufferId: 1, windowId: aWindow(1), at },
    ]);
  });
});

describe("openPath's at in a place still to be made", () => {
  it("is a placeCursor effect of the buffer, with no window yet", () => {
    const s = openPath(start(), { file: machineFile("a") }).session;
    const at = { lineNumber: 40, column: 1 };
    for (const where of [{ tab: true }, { split: "down" as const }])
      expect(
        openPath(s, { file: machineFile("b"), at, ...where }).effects.at(-1),
      ).toEqual({
        type: "placeCursor",
        bufferId: 2,
        at,
      });
  });
});

describe("openChosen: an open from outside a window's commands", () => {
  it("a file another window shows: the Editor window named shows it too (`switchbuf` uselast), at `at`", () => {
    const at = { lineNumber: 3, column: 2 };
    const step = openChosen(two(), {
      file: machineFile("a"),
      windowId: aWindow(2),
      at,
    });
    expect(step.session.windows.get(aWindow(2))?.bufferId).toBe(1);
    expect(step.session.windows.get(aWindow(1))?.bufferId).toBe(1);
    expect(currentWindow(step.session).id).toBe(aWindow(2));
    expect(cursorsFor(step.session, aWindow(2))?.cursors[0].head).toEqual(at);
    expect(splits(step)).toBe(false);
  });

  it("no Editor window: beside the window named, on the side named, and the keys stay with focus false", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      windowId: undefined,
      beside: aWindow(1),
      side: "down",
      focus: false,
    });
    expect(step.session.windows.get(aWindow(1))?.bufferId).toBe(1);
    expect(step.effects.at(-1)).toEqual({
      type: "pane",
      words: splitWords("down", 3, []),
    });
  });

  it("no Editor window, a file a window shows already: that window, the cursor at `at`, nothing split", () => {
    const at = { lineNumber: 3, column: 2 };
    const step = openChosen(two(), {
      file: machineFile("a"),
      windowId: undefined,
      beside: aWindow(2),
      at,
    });
    expect(step.effects).toEqual([
      { type: "pane", words: ["focus", `editor:${aWindow(1)}`] },
      { type: "placeCursor", bufferId: 1, windowId: aWindow(1), at },
    ]);
    expect(currentWindow(step.session).id).toBe(aWindow(1));
    expect(cursorsFor(step.session, aWindow(1))?.cursors[0].head).toEqual(at);
  });

  it("an empty untitled window takes the file in place; with no window, a new tab", () => {
    const step = openChosen(start(), {
      file: machineFile("src/a.ts"),
      windowId: aWindow(1),
    });
    expect(bufferOf(step.session, 1)).toMatchObject({
      kind: "file",
      file: machineFile("/work/src/a.ts"),
    });
    expect(splits(step)).toBe(false);
    const none = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      windowId: undefined,
    });
    expect(none.effects.at(-1)).toMatchObject({
      type: "pane",
      words: ["tab", "new", "--kind", "editor", "--buffer", "1", "--focus"],
    });
    // An Agent's open (focus false): the new tab does not take the keys.
    const quiet = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      windowId: undefined,
      focus: false,
    });
    expect(quiet.effects.at(-1)).toMatchObject({
      type: "pane",
      words: ["tab", "new", "--kind", "editor", "--buffer", "1"],
    });
  });
});

describe("openChosen: the file tree's keys, as nvim-tree's", () => {
  /** The first four words of the last pane command (`split right --of editor:1`). */
  const lastPane = (step: SessionStep) => {
    const last = step.effects.at(-1);
    return last?.type === "pane" ? last.words.slice(0, 4) : undefined;
  };

  it("edit: the Editor window last used shows the file (its page's own doing), no window made", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      windowId: aWindow(1),
    });
    expect(step.session.windows.get(aWindow(1))?.bufferId).toBe(3);
    expect(step.session.windows.get(aWindow(1))?.alternate).toBe(1);
    expect(step.session.windows.size).toBe(2);
    expect(currentWindow(step.session).id).toBe(aWindow(1));
    expect(splits(step)).toBe(false);
  });

  it("edit with focus false: the window shows the file, the keys stay", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      windowId: aWindow(1),
      focus: false,
    });
    expect(step.session.windows.get(aWindow(1))?.bufferId).toBe(3);
    expect(currentWindow(step.session).id).toBe(aWindow(2));
  });

  it("vsplit right of the window, split below it", () => {
    const right = openChosen(two(), {
      file: machineFile("c"),
      way: "right",
      windowId: aWindow(1),
    });
    expect(right.session.windows.get(aWindow(1))?.bufferId).toBe(1);
    expect(lastPane(right)).toEqual([
      "split",
      "right",
      "--of",
      `editor:${aWindow(1)}`,
    ]);
    const below = openChosen(two(), {
      file: machineFile("c"),
      way: "down",
      windowId: aWindow(1),
    });
    expect(lastPane(below)).toEqual([
      "split",
      "down",
      "--of",
      `editor:${aWindow(1)}`,
    ]);
  });

  it("no Editor window: a new window right of `beside`; with none, a new tab", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      windowId: undefined,
      beside: aWindow(2),
    });
    expect(step.session.windows.get(aWindow(2))?.bufferId).toBe(2);
    expect(lastPane(step)).toEqual([
      "split",
      "right",
      "--of",
      `editor:${aWindow(2)}`,
    ]);
    // A window shows it already (a double click's second open, before
    // the tab says so): that one, nothing split.
    const again = openChosen(two(), {
      file: machineFile("a"),
      way: "edit",
      windowId: undefined,
      beside: aWindow(2),
    });
    expect(again.effects).toEqual([
      { type: "pane", words: ["focus", `editor:${aWindow(1)}`] },
    ]);
    const none = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      way: "down",
      windowId: undefined,
    });
    expect(lastPane(none)).toEqual(["tab", "new", "--kind", "editor"]);
  });
});
