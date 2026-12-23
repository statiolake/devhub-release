/**
 * Keys fed after a command changed the current window (`docs/editor.md`
 * "Buffers, windows, tab pages", the session port): the rest goes on in
 * the new current window's engine (`CreateEngine.elsewhere`), as the page
 * gives it: a macro's `<C-w>w x`, the rest of an ex line (`:b 2 | s///`),
 * fed or not as it was where it started.
 */

import { machineFile } from "../../model/workspaceFile";
import { VIM_WINDOW_ENTRIES } from "./windowKeys.testKit";
import { describe, expect, it } from "vitest";
import {
  currentWindowId,
  type Session,
  type SessionStep,
  type WindowId,
} from "../session/model";
import { openPath } from "../session/open";
import { goToWindow, openWindow } from "../session/windows";
import { builtinRegistry } from "./builtins";
import type { Engine } from "./engine";
import { createEngine } from "./createEngine";
import {
  EditorHub,
  StateStore,
  type ExecutorServices,
  type SharedServices,
} from "./services";
import { parseKeys } from "./keys";
import { OptionStore } from "./optionStore";
import { RegisterStore } from "./registers";
import { StringBuffer } from "./stringBuffer";
import { FakeView } from "./fakeView.testKit";
import { FakeTree, oneWindow } from "./tree.testKit";
import type { Pos } from "./types";

// `<C-w>w` as Vim has it: the Editor binds no window key by default.
const registry = builtinRegistry("mac").with(VIM_WINDOW_ENTRIES);

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/**
 * A session (`session`), a text per buffer number, and an engine per window
 * made when the window is first asked for, at `at` of its number or 1:1;
 * keys typed go to the current window's engine, as the page gives them.
 */
function editor(
  session: Session,
  texts: Readonly<Record<number, string>>,
  at: Readonly<Record<number, Pos>> = {},
) {
  const tree = new FakeTree(session);
  const store = tree.store;
  const hub = new EditorHub();
  const shared: SharedServices = {
    hub,
    registers: new RegisterStore(undefined, {
      lastInserted: () => hub.engines.lastInserted,
      fileName: () => undefined,
      lastSearch: () => undefined,
    }),
    options: new OptionStore(registry),
    state: new StateStore(),
  };
  const buffers = new Map<number, StringBuffer>();
  const bufferOf = (n: number) => {
    let b = buffers.get(n);
    if (!b) {
      b = new StringBuffer(texts[n] ?? "", { id: n });
      buffers.set(n, b);
    }
    return b;
  };
  // An engine per window and buffer: a window that came to show another
  // buffer gets a new one, as on the page.
  const engines = new Map<
    string,
    { engine: Engine; services: ExecutorServices }
  >();
  const engineOf = (window: WindowId) => {
    const win = store.state.windows.get(window);
    if (!win) throw new Error(`no window ${String(window)}`);
    const key = `${String(window)}:${String(win.buffer)}`;
    let made = engines.get(key);
    if (!made) {
      const buffer = bufferOf(win.buffer);
      const pos = at[window] ?? { lineNumber: 1, column: 1 };
      made = createEngine({
        buffer,
        view: new FakeView(buffer),
        registry,
        shared,
        session: store,
        cursors: { cursors: [{ head: pos, anchor: pos }], primary: 0 },
        elsewhere: () => {
          const now = currentWindowId(store.state);
          const there = engineOf(now);
          return there.engine === made?.engine
            ? undefined
            : { core: there.engine, services: there.services };
        },
      });
      engines.set(key, made);
    }
    return made;
  };
  const current = () => engineOf(currentWindowId(store.state)).engine;
  return {
    store,
    tree,
    /** The tree answers the oldest pane command: the keyboard went to `window`. */
    went: (window: WindowId) =>
      tree.answer((now) => goToWindow(now, window, { place: false })),
    shared,
    text: (n: number) => bufferOf(n).getValue(),
    engineOf: (w: WindowId) => engineOf(w).engine,
    current,
    keys(typed: string) {
      for (const key of parseKeys(typed)) current().handleKey(key);
    },
    line(text: string) {
      current().handleKey(":");
      current().handleLine(text);
    },
  };
}

/** Windows 1 and 2 on buffer 1, window 1 current. */
function twoWindows(): Session {
  const s = must(openPath(oneWindow(), { file: machineFile("a") }));
  return must(openWindow(s, { from: 1 }).step);
}

describe("fed keys after a window change", () => {
  it("a macro's keys after <C-w>w run in the window it went to", async () => {
    const e = editor(
      twoWindows(),
      { 1: "abc\nxyz\nmno" },
      { 2: { lineNumber: 3, column: 1 } },
    );
    // Recorded as typed: <C-w>w goes to window 2, x deletes there.
    e.keys("qa<C-w>wxq");
    expect(e.tree.sent).toEqual([["focus", "next"]]);
    // Held until the tree has answered.
    expect(e.text(1)).toBe("abc\nxyz\nmno");
    await e.went(2);
    expect(e.text(1)).toBe("abc\nxyz\nno");
    e.keys("<C-w>w");
    await e.went(1);
    expect(currentWindowId(e.store.state)).toBe(1);
    expect(e.shared.registers.get("a")?.values).toEqual([["<C-w>wx"]]);
    e.keys("@a");
    await e.went(2);
    expect(e.text(1)).toBe("abc\nxyz\no");
    expect(currentWindowId(e.store.state)).toBe(2);
  });

  it(":normal's keys after a window change run there, at N cursors", async () => {
    const e = editor(twoWindows(), { 1: "abc\nxyz\nmno" });
    e.engineOf(2).handleViewCursors({
      cursors: [2, 3].map((line) => {
        const pos = { lineNumber: line, column: 1 };
        return { head: pos, anchor: pos };
      }),
      primary: 0,
    });
    e.line("normal <C-w>wx");
    await e.went(2);
    expect(e.text(1)).toBe("abc\nyz\nno");
    expect(e.text(1)).not.toBe("bc\nxyz\nmno");
  });

  it("the rest of an ex line runs in the buffer the window came to show", () => {
    let s = must(openPath(oneWindow(), { file: machineFile("b") }));
    s = must(openPath(s, { file: machineFile("a") }));
    const e = editor(s, { 1: "one", 2: "foo" });
    expect(currentWindowId(e.store.state)).toBe(1);
    e.line("b 1 | s/o/0/g");
    expect(e.text(1)).toBe("0ne");
    expect(e.text(2)).toBe("foo");
  });

  it("fed there as it was fed here: a macro's ex line cannot ask after the change", () => {
    let s = must(openPath(oneWindow(), { file: machineFile("b") }));
    s = must(openPath(s, { file: machineFile("a") }));
    const e = editor(s, { 1: "one", 2: "foo" });
    e.shared.registers.yank("c", {
      type: "char",
      values: [[":b 1|s/o/0/gc<CR>"]],
    });
    e.keys("@c");
    expect(currentWindowId(e.store.state)).toBe(1);
    expect(e.current().question).toBeUndefined();
    expect(e.text(1)).toBe("one");
    expect(e.text(2)).toBe("foo");
  });
});
