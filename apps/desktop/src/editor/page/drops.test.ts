// @vitest-environment jsdom

/** Files dropped on an Editor window: what is done. */

import type { PageId } from "../../model/ids";
import { nextMoment } from "../../model/waiting.testKit";
import { aWorkspaceId } from "../../model/ids.testKit";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { openPath } from "../session/open";
import {
  bufferOf,
  windowOf,
  type Session,
  type SessionStep,
} from "../session/model";
import { openWindow } from "../session/windows";
import { oneWindow, aWindow } from "../core/tree.testKit";
import { carryOutDrop, editorWindowDrop, type DropTarget } from "./drops";
import type { FileTree } from "./fileTree/tree";
import type { PageOver } from "../../shell/pageDrops/registry";
import { toAppError } from "../../shell/failure";

/** Window 1 on `a.ts` (current), window 2 on `b.ts`. */
function world(): Session {
  const made = openWindow(oneWindow("a.ts"), aWindow(2), {});
  return openPath(made.session, {
    file: machineFile("b.ts"),
    windowId: aWindow(2),
  }).session;
}

class FakeTarget implements DropTarget {
  said: string[] = [];
  focused = 0;
  jumps: PageId[] = [];
  constructor(public session: Session) {}
  textWindow() {
    return undefined;
  }
  markJump(windowId: PageId) {
    this.jumps.push(windowId);
  }
  runStep(step: SessionStep) {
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
}

describe("carrying out a drop", () => {
  it("opens the first file in the Editor window dropped on (a jump there), the rest as buffers, focuses the page, and says a folder is not opened", async () => {
    const target = new FakeTarget(world());
    const left = aWindow(2);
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
    expect(bufferOf(s, windowOf(s, left).bufferId).file?.path).toBe(
      "/work/c.ts",
    );
    expect(bufferOf(s, windowOf(s, aWindow(1)).bufferId).file?.path).toBe(
      "/work/a.ts",
    );
    expect(target.jumps).toEqual([left]);
    expect(
      [...s.buffers.values()].some((one) => one.file?.path === "/work/d.ts"),
    ).toBe(true);
    expect(
      [...s.buffers.values()].some((one) => one.file?.path === "/work/lib"),
    ).toBe(false);
    await nextMoment();
    expect(target.said).toEqual(["フォルダは開けません: lib"]);
    expect(target.focused).toBe(1);
  });

  it("a remote Workspace: refused, saying this Mac's files cannot be opened there, and nothing else happens", () => {
    const before = world();
    const target = new FakeTarget(before);
    let refused: unknown;
    try {
      carryOutDrop(
        target,
        aWindow(1),
        [{ path: "/Users/user/notes.md", folder: false }],
        "nas",
      );
    } catch (error: unknown) {
      refused = error;
    }
    expect(toAppError(refused)).toMatchObject({
      code: "operation_failed",
      summary:
        "このワークスペースは nas にあるため、このマシンのファイルは開けません",
      detail: "/Users/user/notes.md",
    });
    expect(target.session).toBe(before);
    expect(target.focused).toBe(0);
  });

  it("near a side of an Editor window: beside it, that half marked; in its middle: in it", async () => {
    const target = new FakeTarget(world());
    const element = document.createElement("div");
    element.getBoundingClientRect = () => new DOMRect(100, 100, 300, 300);
    const { files } = editorWindowDrop(
      target,
      {} as FileTree,
      aWindow(2),
      () => false,
      undefined,
      aWorkspaceId("w1"),
    );
    const at = (x: number, y: number) =>
      ({
        page: "p",
        element,
        target: element,
        source: "tree",
        copy: false,
        x,
        y,
      }) as const;
    expect(files!.over(at(250, 250))).toEqual({
      kind: "lands",
      effect: "copy",
      mark: element,
    });
    expect(files!.over(at(120, 250))).toEqual({
      kind: "lands",
      effect: "copy",
      mark: element,
      side: "left",
    });
    const sent: SessionStep[] = [];
    const run = target.runStep.bind(target);
    target.runStep = (step) => {
      sent.push(step);
      return run(step);
    };
    await files!.take({
      ...at(120, 250),
      entries: [{ path: "/work/c.ts", folder: false }],
      say: () => undefined,
    });
    expect(JSON.stringify(sent[0]!.effects)).toContain('"split","left"');
    expect(
      bufferOf(target.session, windowOf(target.session, aWindow(2)).bufferId)
        .file?.path,
    ).toBe("/work/b.ts");
  });

  it("a File with no path on disk is nothing to open", () => {
    const before = world();
    const target = new FakeTarget(before);
    carryOutDrop(target, aWindow(1), [{ path: "", folder: false }], undefined);
    expect(target.session).toBe(before);
    expect(target.focused).toBe(0);
  });
});

describe("an Editor window dragged onto another", () => {
  const over = (windowId: PageId, workspace = "w1"): PageOver => ({
    page: "p",
    element: document.body,
    target: document.body,
    x: 0,
    y: 0,
    again: () => {},
    dragged: {
      by: "pane",
      pageId: windowId,
      content: { kind: "editor" },
      workspaceId: aWorkspaceId(workspace),
    },
  });
  const drop = (target: DropTarget) =>
    editorWindowDrop(
      target,
      {} as FileTree,
      aWindow(2),
      () => false,
      undefined,
      aWorkspaceId("w1"),
    ).page!;

  it("moves its buffer there, with its cursors, and closes", async () => {
    const target = new FakeTarget(world());
    const cursors = windowOf(target.session, aWindow(1)).cursorsByBuffer;
    const moved = windowOf(target.session, aWindow(1)).bufferId;
    expect(drop(target).over(over(aWindow(1)))).toMatchObject({
      says: "ここに a.ts を移す",
    });
    let effects: SessionStep["effects"] = [];
    target.runStep = (step) => {
      ({ effects } = step);
      target.session = step.session;
      return Promise.resolve();
    };
    await drop(target).take(over(aWindow(1)));
    const into = windowOf(target.session, aWindow(2));
    expect(into.bufferId).toBe(moved);
    expect(into.cursorsByBuffer.get(moved)).toEqual(cursors.get(moved));
    expect(target.session.current).toBe(aWindow(2));
    expect(JSON.stringify(effects)).toContain('"close"');
    expect(target.focused).toBe(1);
  });

  it("is not taken from another Workspace, nor where it shows the same buffer", () => {
    const target = new FakeTarget(world());
    expect(drop(target).over(over(aWindow(1), "w2"))).toBeUndefined();
    expect(drop(target).over(over(aWindow(2)))).toBeUndefined();
  });
});
