/**
 * `:sp :vs :new :vne :q :q! :clo :on :wq :x :qa :qa! :wqa :xa` through the
 * command line. `w` and `wa` are stand-ins for E3's under their exact ids.
 */

import { describe, expect, it } from "vitest";
import { SessionStore } from "../../../session/host";
import { layoutRects, windowsOf } from "../../../session/layout";
import {
  currentTabPage,
  currentWindow,
  currentWindowId,
  emptySession,
  ok,
  type Session,
  type Step,
} from "../../../session/model";
import { setModified } from "../../../session/buffers";
import { openPath } from "../../../session/open";
import { splitWindow } from "../../../session/windows";
import { defineEx } from "../../registry";
import type { StringBuffer } from "../../stringBuffer";
import { vim as harness } from "../../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

const wins = (s: SessionStore) => windowsOf(currentTabPage(s.state).layout);

/** One window on buffer 1 ("a"). */
function one(modified = false): SessionStore {
  let s = must(openPath(must(emptySession("/work")), { path: "a" }));
  if (modified) s = setModified(s, 1, true);
  return new SessionStore({ session: s, effects: [] });
}

/** Records the lines of the writes and fails when told to. */
function writer(fail = false) {
  const calls: string[] = [];
  const entries = ["write", "wall"].map((name) =>
    defineEx({
      name,
      title: name,
      abbrev: name === "write" ? "w" : "wa",
      bang: true,
      bar: true,
      args: "raw",
      run(ctx, command) {
        calls.push(`${name}${command.bang ? "!" : ""} ${command.args}`.trim());
        if (fail) {
          ctx.error("E212: Can't open file for writing");
          return;
        }
        // the page marks the buffers unmodified once written
        for (const number of ctx.session.state.buffers.keys()) {
          ctx.session.apply(ok(setModified(ctx.session.state, number, false)));
        }
      },
    }),
  );
  return { calls, entries };
}

function vim(text: string, s: SessionStore, w = writer()) {
  return { v: harness(text, { session: s, entries: w.entries }), w };
}

describe(":sp :vs :new :vne", () => {
  it("split the window, on the same buffer", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":sp<CR>");
    expect(wins(s)).toHaveLength(2);
    expect(currentWindow(s.state).buffer).toBe(1);
    expect(s.effects).toEqual([{ type: "openWindow", window: 2, from: 1 }]);
    v.keys(":vs<CR>");
    const layout = currentTabPage(s.state).layout;
    expect(wins(s)).toHaveLength(3);
    expect(JSON.stringify(layout)).toContain('"row"');
  });

  it("with a file open it in the new window", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":sp b.txt<CR>");
    expect(wins(s)).toHaveLength(2);
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/b.txt",
    );
    v.keys(":vs b.txt<CR>");
    expect(s.state.buffers.size).toBe(2);
  });

  it(":new and :vne open an empty buffer", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":new<CR>");
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.kind).toBe(
      "untitled",
    );
    v.keys(":vne<CR>");
    expect(wins(s)).toHaveLength(3);
    expect(s.state.buffers.size).toBe(3);
  });

  it("a | ends the command", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":sp|vs<CR>");
    expect(wins(s)).toHaveLength(3);
  });

  it("run once with N cursors", () => {
    const s = one();
    const { v } = vim("|a|b|c", s);
    v.keys(":sp<CR>");
    expect(wins(s)).toHaveLength(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe(":q :q! :clo :on", () => {
  function three(): SessionStore {
    let s = must(openPath(must(emptySession("/work")), { path: "a" }));
    s = must(splitWindow(s, { side: "right" }));
    s = must(splitWindow(s, { side: "right" }));
    return new SessionStore({ session: s, effects: [] });
  }

  it(":q and :clo close the window; in the last one :q closes its buffer", () => {
    const s = three();
    const { v } = vim("a‖bc", s);
    v.keys(":q<CR>");
    expect(wins(s)).toHaveLength(2);
    v.keys(":clo<CR>");
    expect(wins(s)).toHaveLength(1);
    v.keys(":q<CR>");
    expect(wins(s)).toHaveLength(1);
    expect(v.engine.lastFailed).toBe(false);
    expect(v.engine.message).toBeUndefined();
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.kind).toBe(
      "untitled",
    );
  });

  it(":q leaves a modified buffer hidden, :q! drops it", () => {
    const s = one(true);
    const { v } = vim("a‖bc", s);
    v.keys(":new<CR>:q<CR>");
    expect(s.state.buffers.get(1)).toMatchObject({
      loaded: true,
      modified: true,
    });
    v.keys(":q!<CR>");
    expect(wins(s)).toHaveLength(1);
  });

  it(":q! of the only window showing a modified buffer unloads it", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":new<CR>");
    s.apply(ok(setModified(s.state, 2, true)));
    v.keys(":q!<CR>");
    expect(s.effects).toContainEqual({
      type: "unloadBuffer",
      buffer: 2,
      discard: true,
    });
  });

  it(":on closes the other windows, and says so with one", () => {
    const s = three();
    const { v } = vim("a‖bc", s);
    v.keys(":on<CR>");
    expect(wins(s)).toHaveLength(1);
    v.keys(":only<CR>");
    expect(JSON.stringify(v.engine.message)).toContain(
      "既にウィンドウは 1 つしかありません",
    );
  });

  it("run once with N cursors", () => {
    const s = three();
    const { v } = vim("|a|b|c", s);
    v.keys(":q<CR>");
    expect(wins(s)).toHaveLength(2);
  });

  it("an argument is E488", () => {
    const s = three();
    const { v } = vim("a‖bc", s);
    v.keys(":q now<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(wins(s)).toHaveLength(3);
  });
});

describe(":wq :x", () => {
  function two(modified: boolean): SessionStore {
    const s = one(modified);
    s.apply(splitWindow(s.state, { side: "right" }));
    return s;
  }

  it(":wq writes, then closes the window", () => {
    const s = two(true);
    const { v, w } = vim("a‖bc", s);
    v.keys(":wq<CR>");
    expect(w.calls).toEqual(["write"]);
    expect(wins(s)).toHaveLength(1);
  });

  it(":wq! and :wq file pass them on", () => {
    const s = two(true);
    const { v, w } = vim("a‖bc", s);
    v.keys(":wq! out.txt<CR>");
    expect(w.calls).toEqual(["write! out.txt"]);
  });

  it(":x writes only a modified buffer", () => {
    const clean = two(false);
    const a = vim("a‖bc", clean);
    a.v.keys(":x<CR>");
    expect(a.w.calls).toEqual([]);
    expect(wins(clean)).toHaveLength(1);
    const dirty = two(true);
    const b = vim("a‖bc", dirty);
    b.v.keys(":x<CR>");
    expect(b.w.calls).toEqual(["write"]);
    expect(wins(dirty)).toHaveLength(1);
  });

  it("in the last window it writes, then closes the buffer", () => {
    const s = one(true);
    const { v, w } = vim("a‖bc", s);
    v.keys(":wq<CR>");
    expect(w.calls).toEqual(["write"]);
    expect(v.engine.lastFailed).toBe(false);
    expect(wins(s)).toHaveLength(1);
    expect(s.state.buffers.get(1)?.loaded).toBe(false);
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.kind).toBe(
      "untitled",
    );
  });

  it("a write that fails closes nothing", () => {
    const s = two(true);
    const { v } = vim("a‖bc", s, writer(true));
    v.keys(":wq<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(wins(s)).toHaveLength(2);
  });

  it("run once with N cursors", () => {
    const s = two(true);
    const { v, w } = vim("|a|b|c", s);
    v.keys(":exit<CR>");
    expect(w.calls).toEqual(["write"]);
    expect(wins(s)).toHaveLength(1);
  });
});

describe(":qa :qa! :wqa :xa", () => {
  it(":qa returns to an empty editor, keeping the numbers going", () => {
    const s = one();
    const { v } = vim("a‖bc", s);
    v.keys(":sp<CR>:tabnew<CR>:qa<CR>");
    expect(s.state.tabPages).toHaveLength(1);
    expect(wins(s)).toHaveLength(1);
    expect(s.state.buffers.size).toBe(1);
    const entry = [...s.state.buffers.values()][0];
    expect(entry).toMatchObject({ kind: "untitled", modified: false });
    expect(entry.number).toBeGreaterThan(2);
  });

  it(":qa stops on a modified buffer with E37 / E162 and makes it current", () => {
    const s = one(true);
    const { v } = vim("a‖bc", s);
    v.keys(":new<CR>:qa<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(JSON.stringify(v.engine.message)).toContain("E162");
    expect(currentWindow(s.state).buffer).toBe(1);
    expect(wins(s)).toHaveLength(2);
  });

  it(":qa! and :quitall! drop the changes", () => {
    const s = one(true);
    const { v } = vim("a‖bc", s);
    v.keys(":qa!<CR>");
    expect(s.effects).toContainEqual({
      type: "unloadBuffer",
      buffer: 1,
      discard: true,
    });
    expect(s.state.buffers.get(1)).toBeUndefined();
    const t = one(true);
    vim("a‖bc", t).v.keys(":quita!<CR>");
    expect(t.state.buffers.get(1)).toBeUndefined();
  });

  it(":wqa and :xa write all first, then quit", () => {
    for (const line of [":wqa<CR>", ":xa<CR>", ":wqall<CR>"]) {
      const s = one(true);
      const { v, w } = vim("a‖bc", s);
      v.keys(line);
      expect(w.calls).toEqual(["wall"]);
      expect(s.state.buffers.get(1)).toBeUndefined();
    }
  });

  it(":wqa! writes with !", () => {
    const s = one(true);
    const { v, w } = vim("a‖bc", s);
    v.keys(":wqa!<CR>");
    expect(w.calls).toEqual(["wall!"]);
  });

  it("a write that fails keeps the session", () => {
    const s = one(true);
    const { v } = vim("a‖bc", s, writer(true));
    v.keys(":xa<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(s.state.buffers.get(1)).toBeDefined();
  });

  it("run once with N cursors", () => {
    const s = one();
    const { v } = vim("|a|b|c", s);
    v.keys(":qa<CR>");
    expect(s.state.buffers.size).toBe(1);
    expect(v.cursors.cursors.length).toBeGreaterThan(0);
  });
});

describe("a number before the name, file names", () => {
  const AREA = { x: 0, y: 0, width: 80, height: 24 };
  const geometry = () => ({
    area: AREA,
    lineHeight: 1,
    cellWidth: 1,
    frame: { height: 1, width: 1 },
  });
  function sized(): SessionStore {
    const s = must(openPath(must(emptySession("/work")), { path: "a" }));
    return new SessionStore({ session: s, effects: [] }, undefined, {
      geometry,
    });
  }
  const rect = (s: SessionStore) =>
    layoutRects(currentTabPage(s.state).layout, AREA).get(
      currentWindowId(s.state),
    );

  it(":3sp :20vs :2new :10vne: the new window's lines or columns", () => {
    const s = sized();
    const { v } = vim("a‖bc", s);
    v.keys(":3sp<CR>");
    expect(rect(s)?.height).toBe(4);
    v.keys(":20vs<CR>");
    expect(rect(s)?.width).toBe(21);
    v.keys(":2new<CR>");
    expect(rect(s)?.height).toBe(3);
    v.keys(":10vne<CR>");
    expect(rect(s)?.width).toBe(11);
    expect(wins(s)).toHaveLength(5);
  });

  it(":4sp {file} opens it, sized", () => {
    const s = sized();
    const { v } = vim("a‖bc", s);
    v.keys(":4sp b.txt<CR>");
    expect(rect(s)?.height).toBe(5);
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/b.txt",
    );
  });

  it("a range that is not a number is E14", () => {
    const s = sized();
    const { v } = vim("a‖bc", s);
    v.keys(":.sp<CR>");
    expect(v.engine.message).toEqual({
      text: "E14: 行の指定が正しくありません",
      error: true,
    });
    expect(wins(s)).toHaveLength(1);
  });

  it("% # ~ expand in a file argument", () => {
    const s = sized();
    const { v } = vim("a‖bc", s);
    v.keys(":sp %:r.txt<CR>");
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/a.txt",
    );
    v.keys(":vs #<CR>");
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/a",
    );
    v.keys(":new %:h/x/y<CR>");
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/x/y",
    );
    v.keys(":vne ~/z<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E474");
    expect(wins(s)).toHaveLength(4);
  });

  it("run once with N cursors", () => {
    const s = sized();
    const { v } = vim("|a|b|c", s);
    v.keys(":5sp<CR>");
    expect(wins(s)).toHaveLength(2);
    expect(rect(s)?.height).toBe(6);
  });
});

describe("the buffer's modified state as its text has it now", () => {
  /** One window on buffer 1 (two with `split`), whose modified state is the harness buffer's. */
  function live(split: boolean) {
    const ref: { buffer?: StringBuffer; saved?: number } = {};
    let s = must(openPath(must(emptySession("/work")), { path: "a" }));
    if (split) s = must(splitWindow(s, { side: "right" }));
    const store = new SessionStore({ session: s, effects: [] }, undefined, {
      live: (now) =>
        ref.buffer === undefined
          ? now
          : setModified(
              now,
              1,
              ref.buffer.getAlternativeVersionId() !== ref.saved,
            ),
    });
    const made = vim("a‖bc", store);
    ref.buffer = made.v.buffer;
    ref.saved = made.v.buffer.getAlternativeVersionId();
    return { s: store, ...made };
  }

  it(":x writes a change made before it on the same line", () => {
    const { s, v, w } = live(true);
    v.keys(":s/a/A/ | x<CR>");
    expect(w.calls).toEqual(["write"]);
    expect(wins(s)).toHaveLength(1);
  });

  it(":qa stops on a change made before it on the same line", () => {
    const { s, v } = live(false);
    v.keys(":s/a/A/ | qa<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E37");
    expect(s.state.buffers.get(1)?.modified).toBe(true);
    expect(v.buffer.getValue()).toBe("Abc");
  });
});

describe(":restart", () => {
  it("restarts the Editor: one effect, the session kept as it is", () => {
    const s = one(true);
    const { v } = vim("a‖bc", s);
    const before = s.state;
    v.keys(":restart<CR>");
    expect(v.engine.lastFailed).toBe(false);
    expect(s.effects).toEqual([{ type: "restartEditor" }]);
    expect(s.state).toBe(before);
    v.keys(":restart x<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E488");
  });

  it("run once with N cursors", () => {
    const s = one();
    const { v } = vim("|a|b|c", s);
    v.keys(":restart<CR>");
    expect(s.effects).toEqual([{ type: "restartEditor" }]);
  });
});
