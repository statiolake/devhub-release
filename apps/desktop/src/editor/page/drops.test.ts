/** Files dropped on an Editor window: what is done. */

import { describe, expect, it } from "vitest";
import { openPath } from "../session/open";
import { bufferOf, windowOf, type Session, type Step } from "../session/model";
import { openWindow } from "../session/windows";
import { oneWindow } from "../core/testing/tree";
import { carryOutDrop, type DropTarget } from "./drops";
import { DropRefusal } from "../../shell/pageDrops/registry";

/** Window 1 on `a.ts` (current), window 2 on `b.ts`. */
function world(): Session {
  const made = openWindow(oneWindow("a.ts"), {});
  return openPath(made.step.session, { path: "b.ts", window: made.window })
    .session;
}

class FakeTarget implements DropTarget {
  said: string[] = [];
  focused = 0;
  jumps: number[] = [];
  constructor(public session: Session) {}
  textWindow() {
    return undefined;
  }
  markJump(window: number) {
    this.jumps.push(window);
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
}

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
  });

  it("a remote Workspace: refused, saying this Mac's files cannot be opened there, and nothing else happens", () => {
    const before = world();
    const target = new FakeTarget(before);
    let refused: unknown;
    try {
      carryOutDrop(
        target,
        1,
        [{ path: "/Users/me/notes.md", folder: false }],
        "nas",
      );
    } catch (error: unknown) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DropRefusal);
    expect((refused as DropRefusal).message).toBe(
      "このワークスペースは nas にあるため、この Mac のファイルは開けません",
    );
    expect((refused as DropRefusal).detail).toBe("/Users/me/notes.md");
    expect(target.session).toBe(before);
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
