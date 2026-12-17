/** Files dropped from the OS: which window takes them, and what is done. */

import { describe, expect, it } from "vitest";
import { openPath } from "../session/open";
import { bufferOf, windowOf, type Session, type Step } from "../session/model";
import { openWindow } from "../session/windows";
import { oneWindow } from "../core/testing/tree";
import {
  carryOutDrop,
  dropWindowAt,
  type DropTarget,
  type DropWindow,
} from "./drops";
import type { EditorNotice } from "./notices";

/** Window 1 on `a.ts` (current), window 2 on `b.ts`. */
function world(): Session {
  const made = openWindow(oneWindow("a.ts"), {});
  return openPath(made.step.session, { path: "b.ts", window: made.window })
    .session;
}

/** Window 1 at the left half of the places, window 2 at the right. */
const DRAWN: readonly DropWindow[] = [
  { window: 1, rect: { x: 0, y: 0, width: 400, height: 578 } },
  { window: 2, rect: { x: 400, y: 0, width: 400, height: 578 } },
];

class FakeTarget implements DropTarget {
  said: string[] = [];
  notices: EditorNotice[] = [];
  focused = 0;
  jumps: number[] = [];
  constructor(public session: Session) {}
  textWindow() {
    return undefined;
  }
  markJump(window: number) {
    this.jumps.push(window);
  }
  dropWindows() {
    return DRAWN;
  }
  runStep(step: Step) {
    expect(step.error).toBeUndefined();
    this.session = step.session;
    return Promise.resolve();
  }
  focus() {
    this.focused += 1;
  }
  sayCannot(text: string) {
    this.said.push(text);
  }
  whenRead() {
    return Promise.resolve();
  }
  report(notice: EditorNotice) {
    this.notices.push(notice);
  }
}

describe("where a drop lands", () => {
  it("the window drawn under the pointer, or nothing", () => {
    expect(dropWindowAt(DRAWN, 100, 300)?.window).toBe(1);
    expect(dropWindowAt(DRAWN, 700, 300)?.window).toBe(2);
    expect(dropWindowAt(DRAWN, 400, 0)?.window).toBe(2);
    // Below the places (the status line, another pane) takes nothing.
    expect(dropWindowAt(DRAWN, 100, 590)).toBeUndefined();
  });

  it("a window held off screen (no size) takes nothing", () => {
    const held: DropWindow[] = [
      { window: 1, rect: { x: 0, y: 0, width: 0, height: 0 } },
    ];
    expect(dropWindowAt(held, 0, 0)).toBeUndefined();
  });
});

describe("carrying out a drop", () => {
  it("opens the first file in the Editor window dropped on (a jump there), the rest as buffers, focuses the page, and says a folder is not opened", async () => {
    const target = new FakeTarget(world());
    const left = 2;
    carryOutDrop(
      target,
      left,
      [
        { path: "/work/c.ts", folder: false },
        { path: "/work/lib", folder: true },
        { path: "/work/d.ts", folder: false },
      ],
      undefined,
    );
    const s = target.session;
    // An Editor window shows its buffers in turn: the drop switches it.
    expect(bufferOf(s, windowOf(s, left).buffer).path).toBe("/work/c.ts");
    expect(bufferOf(s, windowOf(s, 1).buffer).path).toBe("/work/a.ts");
    expect(target.jumps).toEqual([left]);
    expect(
      [...s.buffers.values()].some((one) => one.path === "/work/d.ts"),
    ).toBe(true);
    expect(
      [...s.buffers.values()].some((one) => one.path === "/work/lib"),
    ).toBe(false);
    await new Promise((settle) => setTimeout(settle, 0));
    expect(target.said).toEqual(["フォルダは開けません: lib"]);
    expect(target.focused).toBe(1);
    expect(target.notices).toEqual([]);
  });

  it("a remote Workspace: a notice says this Mac's files cannot be opened there, and nothing else happens", () => {
    const before = world();
    const target = new FakeTarget(before);
    carryOutDrop(
      target,
      1,
      [{ path: "/Users/me/notes.md", folder: false }],
      "nas",
    );
    expect(target.session).toBe(before);
    expect(target.notices).toEqual([
      {
        summary:
          "このワークスペースは nas にあるため、この Mac のファイルは開けません",
        detail: "/Users/me/notes.md",
      },
    ]);
    expect(target.focused).toBe(0);
  });

  it("a File with no path on disk is nothing to open", () => {
    const before = world();
    const target = new FakeTarget(before);
    carryOutDrop(target, 1, [{ path: "", folder: false }], undefined);
    expect(target.session).toBe(before);
    expect(target.focused).toBe(0);
  });
});
