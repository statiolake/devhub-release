/** Opening files where the pickers, `:e` `:sp` `:tabe` and the opens from outside the windows ask. */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { setModified } from "./session.testKit";
import { oneWindow } from "../core/tree.testKit";
import {
  bufferOf,
  cursorsFor,
  currentWindow,
  emptySession,
  type Session,
  type SessionStep,
} from "./model";
import { openChosen, openPath } from "./open";
import { goToWindow, openWindow } from "./windows";

const start = (): Session => oneWindow();

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

describe("session openPath", () => {
  it("the empty [No Name] buffer takes the first file: same number, reloaded", () => {
    const step = openPath(start(), { file: machineFile("src/a.ts") });
    expect(step.effects).toEqual([
      { type: "unloadBuffer", buffer: 1, discard: false },
      { type: "loadBuffer", buffer: 1 },
    ]);
    expect(bufferOf(step.session, 1)).toMatchObject({
      kind: "file",
      file: machineFile("/work/src/a.ts"),
    });
    expect(step.session.buffers.size).toBe(1);
  });

  it("a [No Name] buffer with text (modified) is kept; the file is a new buffer, the old one the alternate", () => {
    const s = setModified(start(), 1, true);
    const step = openPath(s, { file: machineFile("a") });
    expect(step.effects).toEqual([{ type: "loadBuffer", buffer: 2 }]);
    expect(currentWindow(step.session)).toMatchObject({
      buffer: 2,
      alternate: 1,
    });
  });

  it("<CR> in the current window, <C-x> a split below, <C-v> one beside, a new tab; at a line", () => {
    let s = must(openPath(start(), { file: machineFile("a") }));
    const below = openPath(s, { file: machineFile("b"), split: "below" });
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
    s = must(openPath(s, { file: machineFile("c"), split: "right", at }));
    expect(s.windows.get(1)?.cursorsByBuffer.get(3)).toEqual({
      cursors: [{ head: at, anchor: at }],
      primary: 0,
    });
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
      { type: "loadBuffer", buffer: 1 },
      {
        type: "pane",
        words: ["tab", "new", "--kind", "editor", "--buffer", "1", "--focus"],
      },
    ]);
  });

  it("in another window than the current one, the cursor goes in that window", () => {
    let s = must(openPath(start(), { file: machineFile("a") }));
    const made = openWindow(s, { from: 1 });
    s = must(goToWindow(must(made.step), made.window, { place: false }));
    s = must(openPath(s, { file: machineFile("b") }));
    const at = { lineNumber: 2, column: 1 };
    s = must(openPath(s, { file: machineFile("c"), window: 1, at }));
    expect(s.windows.get(1)).toMatchObject({ buffer: 3, alternate: 1 });
    expect(cursorsFor(s, 1)?.cursors[0].head).toEqual(at);
    expect(currentWindow(s).id).toBe(2);
  });
});

describe("openPath's at", () => {
  it("is a placeCursor effect too, for the window that already shows the file", () => {
    let s = start();
    s = openPath(s, { file: machineFile("a") }).session;
    const at = { lineNumber: 4, column: 2 };
    const step = openPath(s, { file: machineFile("a"), at });
    expect(step.effects).toEqual([
      { type: "placeCursor", buffer: 1, window: 1, at },
    ]);
  });
});

describe("openPath's at in a place still to be made", () => {
  it("is a placeCursor effect of the buffer, with no window yet", () => {
    const s = openPath(start(), { file: machineFile("a") }).session;
    const at = { lineNumber: 40, column: 1 };
    for (const where of [{ tab: true }, { split: "below" as const }])
      expect(
        openPath(s, { file: machineFile("b"), at, ...where }).effects.at(-1),
      ).toEqual({
        type: "placeCursor",
        buffer: 2,
        at,
      });
  });
});

describe("openChosen: an open from outside a window's commands", () => {
  /** Window 1 on `a`, window 2 on `b`, current. */
  function two(): Session {
    let s = must(openPath(start(), { file: machineFile("a") }));
    const made = openWindow(s, { from: 1 });
    s = must(goToWindow(must(made.step), made.window, { place: false }));
    return must(openPath(s, { file: machineFile("b") }));
  }

  it("a file another window shows: the Editor window named shows it too (`switchbuf` uselast), at `at`", () => {
    const at = { lineNumber: 3, column: 2 };
    const step = openChosen(two(), { file: machineFile("a"), window: 2, at });
    expect(step.session.windows.get(2)?.buffer).toBe(1);
    expect(step.session.windows.get(1)?.buffer).toBe(1);
    expect(currentWindow(step.session).id).toBe(2);
    expect(cursorsFor(step.session, 2)?.cursors[0].head).toEqual(at);
    expect(
      step.effects.some(
        (one) => one.type === "pane" && one.words[0] === "split",
      ),
    ).toBe(false);
  });

  it("no Editor window: beside the window named, on the side named, and the keys stay with focus false", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      window: undefined,
      beside: 1,
      side: "below",
      focus: false,
    });
    expect(step.session.windows.get(1)?.buffer).toBe(1);
    expect(step.effects.at(-1)).toEqual({
      type: "pane",
      words: [
        "split",
        "down",
        "--of",
        "editor:1",
        "--kind",
        "editor",
        "--buffer",
        "3",
      ],
    });
  });

  it("no Editor window, a file a window shows already: that window, the cursor at `at`, nothing split", () => {
    const at = { lineNumber: 3, column: 2 };
    const step = openChosen(two(), {
      file: machineFile("a"),
      window: undefined,
      beside: 2,
      at,
    });
    expect(step.effects).toEqual([
      { type: "pane", words: ["focus", "editor:1"] },
      { type: "placeCursor", buffer: 1, window: 1, at },
    ]);
    expect(currentWindow(step.session).id).toBe(1);
    expect(cursorsFor(step.session, 1)?.cursors[0].head).toEqual(at);
  });

  it("an empty untitled window takes the file in place; with no window, a new tab", () => {
    const step = openChosen(start(), {
      file: machineFile("src/a.ts"),
      window: 1,
    });
    expect(bufferOf(step.session, 1)).toMatchObject({
      kind: "file",
      file: machineFile("/work/src/a.ts"),
    });
    expect(
      step.effects.some(
        (one) => one.type === "pane" && one.words[0] === "split",
      ),
    ).toBe(false);
    const none = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      window: undefined,
    });
    expect(none.effects.at(-1)).toMatchObject({
      type: "pane",
      words: ["tab", "new", "--kind", "editor", "--buffer", "1", "--focus"],
    });
    // An Agent's open (focus false): the new tab does not take the keys.
    const quiet = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      window: undefined,
      focus: false,
    });
    expect(quiet.effects.at(-1)).toMatchObject({
      type: "pane",
      words: ["tab", "new", "--kind", "editor", "--buffer", "1"],
    });
  });
});

describe("openChosen: the file tree's keys, as nvim-tree's", () => {
  /** Window 1 on `a`, window 2 on `b`, current. */
  function two(): Session {
    let s = must(openPath(start(), { file: machineFile("a") }));
    const made = openWindow(s, { from: 1 });
    s = must(goToWindow(must(made.step), made.window, { place: false }));
    return must(openPath(s, { file: machineFile("b") }));
  }

  /** The first four words of the last pane command (`split right --of editor:1`). */
  const lastPane = (step: SessionStep) => {
    const last = step.effects.at(-1);
    return last?.type === "pane" ? last.words.slice(0, 4) : undefined;
  };

  it("edit: the Editor window last used shows the file (its page's own doing), no window made", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      window: 1,
    });
    expect(step.session.windows.get(1)?.buffer).toBe(3);
    expect(step.session.windows.get(1)?.alternate).toBe(1);
    expect(step.session.windows.size).toBe(2);
    expect(currentWindow(step.session).id).toBe(1);
    expect(
      step.effects.some(
        (one) => one.type === "pane" && one.words[0] === "split",
      ),
    ).toBe(false);
  });

  it("edit with focus false: the window shows the file, the keys stay", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      window: 1,
      focus: false,
    });
    expect(step.session.windows.get(1)?.buffer).toBe(3);
    expect(currentWindow(step.session).id).toBe(2);
  });

  it("vsplit right of the window, split below it", () => {
    const right = openChosen(two(), {
      file: machineFile("c"),
      way: "right",
      window: 1,
    });
    expect(right.session.windows.get(1)?.buffer).toBe(1);
    expect(lastPane(right)).toEqual(["split", "right", "--of", "editor:1"]);
    const below = openChosen(two(), {
      file: machineFile("c"),
      way: "below",
      window: 1,
    });
    expect(lastPane(below)).toEqual(["split", "down", "--of", "editor:1"]);
  });

  it("no Editor window: a new window right of `beside`; with none, a new tab", () => {
    const step = openChosen(two(), {
      file: machineFile("c"),
      way: "edit",
      window: undefined,
      beside: 2,
    });
    expect(step.session.windows.get(2)?.buffer).toBe(2);
    expect(lastPane(step)).toEqual(["split", "right", "--of", "editor:2"]);
    // A window shows it already (a double click's second open, before
    // the tab says so): that one, nothing split.
    const again = openChosen(two(), {
      file: machineFile("a"),
      way: "edit",
      window: undefined,
      beside: 2,
    });
    expect(again.effects).toEqual([
      { type: "pane", words: ["focus", "editor:1"] },
    ]);
    const none = openChosen(emptySession("/work").session, {
      file: machineFile("a"),
      way: "below",
      window: undefined,
    });
    expect(lastPane(none)).toEqual(["tab", "new", "--kind", "editor"]);
  });
});
