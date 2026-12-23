/** The files main opens in the Editor page, and the `--wait`s on them. */

import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import type { EditorOpenWire } from "../../ipc/editor";
import { deleteBuffers } from "../session/buffers";
import { bufferOfFile } from "../session/buffers";
import {
  bufferOf,
  currentWindow,
  cursorsFor,
  emptySession,
  type Session,
  type SessionStep,
} from "../session/model";
import { closeWindows, goToWindow, openWindow } from "../session/windows";
import { oneWindow } from "../core/tree.testKit";
import { followOpens, stillOpen, type OpenTarget } from "./opens";

class FakeTarget implements OpenTarget {
  /** The pane commands sent, as their words. */
  readonly sent: string[][] = [];
  store: { state: Session };
  focused = 0;
  jumps: number[] = [];
  private readonly listeners = new Set<() => void>();
  constructor(session: Session) {
    this.store = { state: session };
  }
  get session(): Session {
    return this.store.state;
  }
  /** No tab of the tree's here: the current window stands for the one last used. */
  textWindow(): undefined {
    return undefined;
  }
  markJump(window: number): void {
    this.jumps.push(window);
  }
  apply(step: SessionStep): void {
    expect(step.error).toBeUndefined();
    for (const effect of step.effects)
      if (effect.type === "pane") this.sent.push([...effect.words]);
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
  /** The tree answers a `tab new --buffer N`: a window on N, with the keyboard. */
  tabMade(): void {
    const words = this.sent[this.sent.length - 1] ?? [];
    expect(words.slice(0, 2)).toEqual(["tab", "new"]);
    const buffer = Number(words[words.indexOf("--buffer") + 1]);
    const made = openWindow(this.store.state, { buffer });
    this.apply(goToWindow(made.step.session, made.window, { place: false }));
  }
}

async function started(
  held: readonly EditorOpenWire[],
  waited: string[] = [],
  session: Session = oneWindow(),
) {
  const target = new FakeTarget(session);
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

const TAB_NEW = ["tab", "new", "--kind", "editor", "--buffer"];

describe("the Editor page's opens", () => {
  it("opens a held file in the current window at its 1-based line and column, and takes the keys", async () => {
    const { target } = await started([
      { path: "/work/a.ts", line: 12, column: 3, wait: false },
    ]);
    const s = target.store.state;
    const win = currentWindow(s);
    expect(bufferOf(s, win.buffer)).toMatchObject({
      file: machineFile("/work/a.ts"),
    });
    expect(cursorsFor(s, win.id)?.cursors[0]?.head).toEqual({
      lineNumber: 12,
      column: 3,
    });
    expect(target.focused).toBe(1);
  });

  it("selects to the end it is given, in a window there or a new one", async () => {
    const effects: SessionStep["effects"][number][] = [];
    const { target, send } = await started([]);
    const apply = target.apply.bind(target);
    target.apply = (step) => {
      effects.push(...step.effects);
      apply(step);
    };
    const range = { line: 3, column: 1, end: { line: 5, column: 9 } };
    send({ path: "/work/a.ts", ...range, wait: false });
    send({ path: "/work/b.ts", ...range, wait: false, split: "vertical" });
    expect(effects.filter((one) => one.type === "placeCursor")).toEqual([
      expect.objectContaining({
        at: { lineNumber: 3, column: 1 },
        to: { lineNumber: 5, column: 9 },
      }),
      expect.objectContaining({
        at: { lineNumber: 3, column: 1 },
        to: { lineNumber: 5, column: 9 },
      }),
    ]);
  });

  it("opens an extension's file in a split as `:sp`/`:vs` make it, or a new tab", async () => {
    const { target, send } = await started([
      { path: "/work/a.ts", wait: false },
    ]);
    // What the held open sent (the window that shows it focused) aside.
    const from = target.sent.length;
    send({ path: "/work/b.ts", wait: false, split: "horizontal" });
    expect(target.sent[from]?.slice(0, 2)).toEqual(["split", "down"]);
    send({ path: "/work/c.ts", wait: false, split: "vertical" });
    expect(target.sent[from + 1]?.slice(0, 2)).toEqual(["split", "right"]);
    send({ path: "/work/d.ts", wait: false, split: "tab" });
    const s = target.store.state;
    expect(target.sent[from + 2]).toEqual([
      ...TAB_NEW,
      String(bufferOfFile(s, machineFile("/work/d.ts"))),
      "--focus",
    ]);
  });

  it("opens a file in the Editor window last used, which switches its buffer (a jump there), no window made", async () => {
    const { target, send } = await started([
      { path: "/work/a.ts", wait: false },
    ]);
    const s0 = target.store.state;
    const window = currentWindow(s0).id;
    const from = target.sent.length;
    send({ path: "/work/b.ts", wait: false });
    const s = target.store.state;
    expect(currentWindow(s).id).toBe(window);
    expect(bufferOf(s, currentWindow(s).buffer).file?.path).toBe("/work/b.ts");
    expect(target.sent.slice(from).some((w) => w[0] === "split")).toBe(false);
    expect(target.jumps).toContain(window);
  });

  it("an Agent's open (focus false) leaves the keys where they are", async () => {
    const { target, send } = await started([]);
    const before = target.focused;
    send({ path: "/work/b.ts", wait: false, focus: false });
    const s = target.store.state;
    expect(bufferOf(s, currentWindow(s).buffer).file?.path).toBe("/work/b.ts");
    expect(target.focused).toBe(before);
    expect(target.sent.some((w) => w[0] === "focus")).toBe(false);
  });

  it("opens one sent later the same way", async () => {
    const { target, send } = await started([]);
    send({ path: "/work/b.ts", wait: false });
    const s = target.store.state;
    expect(bufferOf(s, currentWindow(s).buffer).file?.path).toBe("/work/b.ts");
  });

  it("with no window current (no Editor place in the tree), opens in a new tab, at its line", async () => {
    const { target } = await started(
      [{ path: "/work/a.ts", line: 3, column: 2, wait: false }],
      [],
      emptySession("/work").session,
    );
    const buffer = bufferOfFile(target.store.state, machineFile("/work/a.ts"));
    expect(target.sent).toEqual([[...TAB_NEW, String(buffer), "--focus"]]);
    target.tabMade();
    const s = target.store.state;
    expect(cursorsFor(s, currentWindow(s).id)?.cursors[0]?.head).toEqual({
      lineNumber: 3,
      column: 2,
    });
  });

  it("puts a --wait file in a tab of its own, and says it is closed once its window closes, not before it is shown", async () => {
    const { target, closed } = await started([
      { path: "/work/COMMIT_EDITMSG", wait: true },
    ]);
    expect(target.sent[0]?.slice(0, 2)).toEqual(["tab", "new"]);
    // Waiting for the tree's window: not closed.
    target.apply({ session: target.store.state, effects: [] });
    expect(closed).toEqual([]);
    target.tabMade();
    expect(closed).toEqual([]);
    const shown = target.store.state.current ?? 0;
    target.apply(closeWindows(target.store.state, [shown], false));
    expect(closed).toEqual(["/work/COMMIT_EDITMSG"]);
    // Told once: a later change says nothing more.
    target.apply({ session: target.store.state, effects: [] });
    expect(closed).toEqual(["/work/COMMIT_EDITMSG"]);
  });

  it("says a --wait file is closed when its buffer is deleted (:bd)", async () => {
    const { target, closed } = await started([
      { path: "/work/notes.md", wait: true },
    ]);
    target.tabMade();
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
