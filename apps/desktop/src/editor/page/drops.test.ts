/** Files dropped from the OS: which place takes them, and what is done. */

import { describe, expect, it } from "vitest";
import { openPath } from "../session/open";
import {
  bufferOf,
  currentWindow,
  currentWindowId,
  emptySession,
  type Session,
  type Step,
} from "../session/model";
import { splitWindow } from "../session/windows";
import { tabNew } from "../session/tabs";
import { carryOutDrop, dropBox, dropPlaceAt, type DropTarget } from "./drops";
import { pageFrames } from "./frames";
import { TAB_STRIP_HEIGHT } from "../../shell/components/tabStrip/metrics";
import type { EditorNotice } from "./notices";

const PAGE = { x: 0, y: 0, width: 800, height: 600 };

/** `a.ts` left, `b.ts` right (current), and a second tab page so the strip shows. */
function world(): Session {
  let s = openPath(emptySession("/work").session, { path: "a.ts" }).session;
  s = tabNew(s, {}).session;
  s = openPath(s, { path: "a.ts" }).session;
  s = splitWindow(s, { side: "right" }).session;
  return openPath(s, { path: "b.ts" }).session;
}

class FakeTarget implements DropTarget {
  said: string[] = [];
  notices: EditorNotice[] = [];
  focused = 0;
  constructor(public session: Session) {}
  chrome() {
    return { frames: pageFrames(this.session, PAGE, 1) };
  }
  runStep(step: Step) {
    expect(step.error).toBeUndefined();
    this.session = step.session;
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
  it("the window under the pointer (its title too), the tab strip, or nothing", () => {
    const s = world();
    const frames = pageFrames(s, PAGE, 1);
    const [left, right] = frames.windows;
    expect(dropPlaceAt(frames, 100, 300)).toEqual({
      kind: "window",
      window: left!.window,
    });
    expect(dropPlaceAt(frames, 700, 300)).toEqual({
      kind: "window",
      window: right!.window,
    });
    // A window's title bar is the window's.
    expect(dropPlaceAt(frames, 100, TAB_STRIP_HEIGHT + 2)).toEqual({
      kind: "window",
      window: left!.window,
    });
    expect(dropPlaceAt(frames, 100, 10)).toEqual({ kind: "tabStrip" });
    // The status bar takes nothing.
    expect(dropPlaceAt(frames, 100, 595)).toBeUndefined();
    // The outline is the window's whole box, title included.
    expect(dropBox(frames, { kind: "window", window: left!.window })).toEqual({
      x: left!.editor.x,
      y: left!.title!.y,
      width: left!.editor.width,
      height: left!.editor.y + left!.editor.height - left!.title!.y,
    });
    expect(dropBox(frames, { kind: "tabStrip" })).toEqual(frames.tabStrip);
  });

  it("a hidden tab strip takes nothing", () => {
    const one = openPath(emptySession("/work").session, {
      path: "a.ts",
    }).session;
    const frames = pageFrames(one, PAGE, 1);
    expect(frames.tabStrip.height).toBe(0);
    expect(dropPlaceAt(frames, 100, 0)).toEqual({
      kind: "window",
      window: currentWindowId(one),
    });
  });
});

describe("carrying out a drop", () => {
  it("opens the files in the window dropped on, focuses the page, and says a folder is not opened", async () => {
    const target = new FakeTarget(world());
    const left = target.chrome().frames.windows[0]!.window;
    carryOutDrop(
      target,
      { kind: "window", window: left },
      [
        { path: "/work/c.ts", folder: false },
        { path: "/work/lib", folder: true },
        { path: "/work/d.ts", folder: false },
      ],
      undefined,
    );
    const s = target.session;
    expect(currentWindowId(s)).toBe(left);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    expect(
      [...s.buffers.values()].some((one) => one.path === "/work/d.ts"),
    ).toBe(true);
    expect(
      [...s.buffers.values()].some((one) => one.path === "/work/lib"),
    ).toBe(false);
    await Promise.resolve();
    expect(target.said).toEqual(["フォルダは開けません: lib"]);
    expect(target.focused).toBe(1);
    expect(target.notices).toEqual([]);
  });

  it("a remote Workspace: a notice says this Mac's files cannot be opened there, and nothing else happens", () => {
    const before = world();
    const target = new FakeTarget(before);
    carryOutDrop(
      target,
      { kind: "tabStrip" },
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
    carryOutDrop(
      target,
      { kind: "tabStrip" },
      [{ path: "", folder: false }],
      undefined,
    );
    expect(target.session).toBe(before);
    expect(target.focused).toBe(0);
  });
});
