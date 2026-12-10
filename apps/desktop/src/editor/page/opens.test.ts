/** The files main opens in the Editor page, and the `--wait`s on them. */

import { describe, expect, it } from "vitest";
import type { EditorOpenWire } from "../../ipc/contract";
import { deleteBuffers } from "../session/buffers";
import {
  bufferOf,
  currentWindow,
  cursorsFor,
  emptySession,
  tabWindows,
  type Session,
  type Step,
} from "../session/model";
import { closeWindow } from "../session/windows";
import { followOpens, stillOpen, type OpenTarget } from "./opens";

class FakeTarget implements OpenTarget {
  store: { state: Session } = { state: emptySession("/work").session };
  focused = 0;
  private readonly listeners = new Set<() => void>();
  apply(step: Step): void {
    expect(step.error).toBeUndefined();
    this.store.state = step.session;
    for (const listener of this.listeners) listener();
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  focus(): void {
    this.focused += 1;
  }
}

async function started(held: readonly EditorOpenWire[], waited: string[] = []) {
  const target = new FakeTarget();
  const closed: string[] = [];
  let send: ((open: EditorOpenWire) => void) | undefined;
  await followOpens(target, {
    onOpen: (listener) => {
      send = listener;
      for (const open of held) listener(open);
      return Promise.resolve(waited);
    },
    closed: (path) => closed.push(path),
  });
  return { target, closed, send: (open: EditorOpenWire) => send?.(open) };
}

describe("the Editor page's opens", () => {
  it("opens a held file in the current window at its 1-based line and column, and takes the keys", async () => {
    const { target } = await started([
      { path: "/work/a.ts", line: 12, column: 3, wait: false },
    ]);
    const s = target.store.state;
    const win = currentWindow(s);
    expect(bufferOf(s, win.buffer)).toMatchObject({ path: "/work/a.ts" });
    expect(cursorsFor(s, win.id)?.cursors[0]?.head).toEqual({
      lineNumber: 12,
      column: 3,
    });
    expect(target.focused).toBe(1);
  });

  it("opens an extension's file in a split as `:sp`/`:vs` make it, or a tab page (XT15)", async () => {
    const { target, send } = await started([
      { path: "/work/a.ts", wait: false },
    ]);
    send({ path: "/work/b.ts", wait: false, split: "horizontal" });
    send({ path: "/work/c.ts", wait: false, split: "vertical" });
    let s = target.store.state;
    expect(s.windows.size).toBe(3);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/c.ts");
    send({ path: "/work/d.ts", wait: false, split: "tab" });
    s = target.store.state;
    expect(s.tabPages).toHaveLength(2);
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/d.ts");
  });

  it("opens one sent later the same way", async () => {
    const { target, send } = await started([]);
    send({ path: "/work/b.ts", wait: false });
    const s = target.store.state;
    expect(bufferOf(s, currentWindow(s).buffer).path).toBe("/work/b.ts");
  });

  it("puts a --wait file in a tab page of its own, and says it is closed once its window closes", async () => {
    const { target, closed } = await started([
      { path: "/work/COMMIT_EDITMSG", wait: true },
    ]);
    expect(target.store.state.tabPages).toHaveLength(2);
    expect(closed).toEqual([]);
    target.apply(closeWindow(target.store.state));
    expect(closed).toEqual(["/work/COMMIT_EDITMSG"]);
    // Told once: a later change says nothing more.
    target.apply({ session: target.store.state, effects: [] });
    expect(closed).toEqual(["/work/COMMIT_EDITMSG"]);
  });

  it("says a --wait file is closed by :q in the editor's only window (its tab page alone left)", async () => {
    const { target, closed } = await started([
      { path: "/work/COMMIT_EDITMSG", wait: true },
    ]);
    // The person closed the other tab page: the file is in the only window.
    const first = target.store.state.tabPages[0];
    target.apply(
      closeWindow(target.store.state, { window: tabWindows(first)[0] }),
    );
    expect(target.store.state.windows.size).toBe(1);
    expect(closed).toEqual([]);
    target.apply(closeWindow(target.store.state));
    expect(closed).toEqual(["/work/COMMIT_EDITMSG"]);
    expect(target.store.state.windows.size).toBe(1);
  });

  it("says a --wait file is closed when its buffer is deleted (:bd)", async () => {
    const { target, closed } = await started([
      { path: "/work/notes.md", wait: true },
    ]);
    const s = target.store.state;
    target.apply(deleteBuffers(s, { buffers: [currentWindow(s).buffer] }));
    expect(closed).toEqual(["/work/notes.md"]);
  });

  it("follows the files main still waits on after the page loaded again", async () => {
    const { closed } = await started([], ["/work/gone.txt"]);
    // Not open in this session at all: closed at once.
    expect(closed).toEqual(["/work/gone.txt"]);
  });

  it("a file is still open while some window shows its loaded buffer", () => {
    const s = emptySession("/work").session;
    expect(stillOpen(s, "/work/x")).toBe(false);
  });
});
