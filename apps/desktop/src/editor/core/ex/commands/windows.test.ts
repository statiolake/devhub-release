/**
 * `:sp :vs :new :vne :q :q! :clo :on :wq :x :qa :qa! :wqa :xa` through the
 * command line: each the tree's pane command (`docs/decisions/layout.md`),
 * and what follows it — the rest of the line, the next line typed
 * ahead, the rest of `:normal` — waiting for the tree's answer. `w` and
 * `wa` are stand-ins for `files.ts`'s under their exact ids.
 */

import { coded } from "../../../../model/vimErrors";
import { describe, expect, it } from "vitest";
import { SessionStore } from "../../../session/host";
import {
  bufferOf,
  currentWindow,
  ok,
  type Session,
} from "../../../session/model";
import { updateBuffer } from "../../../session/buffers";
import { setModified } from "../../../session/session.testKit";
import { goToWindow, openWindow } from "../../../session/windows";
import { defineEx } from "../../registry";
import type { StringBuffer } from "../../stringBuffer";
import { FakeTree, oneWindow } from "../../tree.testKit";
import { vim as harness } from "../../vim.testKit";
import { VIM_WINDOW_ENTRIES } from "../../windowKeys.testKit";

/** Window 1 on buffer 1 ("a"), in a fake tree. */
function one(modified = false): FakeTree {
  const t = new FakeTree(oneWindow("a"));
  if (modified) t.store.update((s) => setModified(s, 1, true));
  return t;
}

/** Records the lines of the writes and fails when told to. */
function writer(fail = false) {
  const calls: string[] = [];
  const entries = ["write", "wall"].map((name) =>
    defineEx({
      name,
      title: name,
      english: "test",
      abbreviation: name === "write" ? "w" : "wa",
      bang: true,
      bar: true,
      args: "raw",
      run(ctx, command) {
        calls.push(`${name}${command.bang ? "!" : ""} ${command.args}`.trim());
        if (fail) {
          ctx.error(coded("E212", "Can't open file for writing"));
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
  // The window keys as Vim has them, for `:normal`: the Editor binds none.
  return {
    v: harness(text, {
      session: s,
      entries: [...VIM_WINDOW_ENTRIES, ...w.entries],
    }),
    w,
  };
}

/** The words of a split of window 1's place on buffer `buffer`. */
const splitOf = (direction: string, buffer: number, ...rest: string[]) => [
  "split",
  direction,
  "--of",
  "editor:1",
  "--kind",
  "editor",
  "--buffer",
  String(buffer),
  "--focus",
  ...rest,
];

/** The tree made window 2 from window 1 and gave it the keyboard. */
const madeTwo = (s: Session) => {
  const made = openWindow(s, { from: 1 });
  return goToWindow(made.step.session, made.window, { place: false });
};

describe(":sp :vs :new :vne", () => {
  it("split the window's place, on the same buffer or a new one", () => {
    for (const [line, words] of [
      [":sp<CR>", splitOf("down", 1)],
      [":vs<CR>", splitOf("right", 1)],
      [":new<CR>", splitOf("down", 2)],
      [":vne<CR>", splitOf("right", 2)],
    ] as const) {
      const t = one();
      vim("a‖bc", t.store).v.keys(line);
      expect(t.sent).toEqual([words]);
    }
  });

  it("with a file: the new window on it", () => {
    const t = one();
    vim("a‖bc", t.store).v.keys(":sp b.txt<CR>");
    const buffer = Number(t.last?.[t.last.indexOf("--buffer") + 1]);
    expect(bufferOf(t.store.state, buffer).file?.path).toBe("/work/b.txt");
  });

  it(":3sp :20vs :2new: the new place's size; :4sp {file} too", () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":3sp<CR>");
    expect(t.last).toEqual(splitOf("down", 1, "--size", "3"));
    const u = one();
    vim("a‖bc", u.store).v.keys(":20vs<CR>");
    expect(u.last).toEqual(splitOf("right", 1, "--size", "20"));
    const w = one();
    vim("a‖bc", w.store).v.keys(":4sp b.txt<CR>");
    expect(w.last?.slice(-2)).toEqual(["--size", "4"]);
  });

  it("a range that is not a number is E14", () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":.sp<CR>");
    expect(v.engine.message).toEqual({
      text: "行の指定が正しくありません",
      code: "E14",
      error: true,
    });
    expect(t.sent).toEqual([]);
  });

  it("% # expand in a file argument", () => {
    const t = one();
    vim("a‖bc", t.store).v.keys(":sp %:r.txt<CR>");
    const buffer = Number(t.last?.[t.last.indexOf("--buffer") + 1]);
    expect(bufferOf(t.store.state, buffer).file?.path).toBe("/work/a.txt");
  });

  it("run once with N cursors", () => {
    const t = one();
    vim("|a|b|c", t.store).v.keys(":vs<CR>");
    expect(t.sent).toHaveLength(1);
  });
});

describe("what follows a window command waits for the tree", () => {
  it("the rest of the line runs in the window that results", async () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":vs | s/a/A/<CR>");
    expect(v.buffer.getValue()).toBe("abc");
    await t.answer(madeTwo);
    expect(currentWindow(t.store.state).id).toBe(2);
    expect(v.buffer.getValue()).toBe("Abc");
  });

  it("a line typed ahead (`:tabnew<CR>:e b<CR>`) runs after the answer", async () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":tabnew<CR>:e b<CR>");
    expect(t.sent).toHaveLength(1);
    expect(currentWindow(t.store.state).buffer).toBe(1);
    await t.answer((s) => {
      const made = openWindow(s, { buffer: 2 });
      return goToWindow(made.step.session, made.window, { place: false });
    });
    expect(
      bufferOf(t.store.state, currentWindow(t.store.state).buffer).file?.path,
    ).toBe("/work/b");
  });

  it(":normal goes on after the answer", async () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":normal <lt>C-w>lix<CR>");
    expect(t.sent).toEqual([["go", "right"]]);
    expect(v.buffer.getValue()).toBe("abc");
    await t.answer();
    expect(v.buffer.getValue()).toBe("axbc");
  });
});

describe(":q :q! :clo :on", () => {
  it("close the window's place through the one close rule; ! forces", () => {
    for (const [line, words] of [
      [":q<CR>", ["close", "editor:1", "--top"]],
      [":clo<CR>", ["close", "editor:1", "--top"]],
      [":q!<CR>", ["close", "editor:1", "--top", "--force"]],
    ] as const) {
      const t = one();
      vim("a‖bc", t.store).v.keys(line);
      expect(t.sent).toEqual([words]);
    }
  });

  it("its window the last on a modified buffer: the Editor refuses :q itself (E37), nothing sent", () => {
    const t = one(true);
    const { v } = vim("a‖bc", t.store);
    v.keys(":q<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.engine.message?.code).toBe("E37");
    expect(t.sent).toEqual([]);
    v.keys(":q!<CR>");
    expect(t.sent).toEqual([["close", "editor:1", "--top", "--force"]]);
  });

  it("the tree's refusal is the command's error", async () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":q<CR>");
    await t.refuse(
      "nothing was closed: %2 (zsh): a command runs. --force closes it anyway.",
    );
    expect(v.engine.message?.error).toBe(true);
    expect(v.engine.message?.text).toContain("--force");
  });

  it("an argument is E488", () => {
    const t = one();
    const { v } = vim("a‖bc", t.store);
    v.keys(":q x<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E488");
    expect(t.sent).toEqual([]);
  });
});

describe(":wq :x", () => {
  it(":wq writes, then closes the window's place", () => {
    const t = one(true);
    const { v, w } = vim("a‖bc", t.store);
    v.keys(":wq<CR>");
    expect(w.calls).toEqual(["write"]);
    expect(t.sent).toEqual([["close", "editor:1", "--top"]]);
  });

  it(":wq! and :wq file pass them on", () => {
    const t = one(true);
    const { v, w } = vim("a‖bc", t.store);
    v.keys(":wq! out.txt<CR>");
    expect(w.calls).toEqual(["write! out.txt"]);
    // The buffer's own changes are not in out.txt's place: `!` closes over them.
    expect(t.sent).toEqual([["close", "editor:1", "--top", "--force"]]);
  });

  it("the ! of :wq! is the write's: the close asks as :q does", () => {
    const t = one(true);
    const { v, w } = vim("a‖bc", t.store);
    v.keys(":wq!<CR>");
    expect(w.calls).toEqual(["write!"]);
    expect(t.sent).toEqual([["close", "editor:1", "--top"]]);
  });

  it(":x writes only a modified buffer", () => {
    const clean = one(false);
    const a = vim("a‖bc", clean.store);
    a.v.keys(":x<CR>");
    expect(a.w.calls).toEqual([]);
    expect(clean.sent).toEqual([["close", "editor:1", "--top"]]);
    const dirty = one(true);
    const b = vim("a‖bc", dirty.store);
    b.v.keys(":x<CR>");
    expect(b.w.calls).toEqual(["write"]);
  });

  it("a write that fails closes nothing", () => {
    const t = one(true);
    const { v } = vim("a‖bc", t.store, writer(true));
    v.keys(":wq<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(t.sent).toEqual([]);
  });
});

describe(":qa :qa! :wqa :xa: every Editor window, all or none", () => {
  it(":qa :quitall close every place of the Editor's kind; ! forces", () => {
    for (const [line, words] of [
      [":qa<CR>", ["close", "editor:1", "--scope", "kind", "--top"]],
      [":quitall<CR>", ["close", "editor:1", "--scope", "kind", "--top"]],
      [
        ":qa!<CR>",
        ["close", "editor:1", "--scope", "kind", "--top", "--force"],
      ],
    ] as const) {
      const t = one();
      vim("a‖bc", t.store).v.keys(line);
      expect(t.sent).toEqual([words]);
    }
  });

  it(":wqa and :xa write all first, then quit", () => {
    for (const line of [":wqa<CR>", ":xa<CR>", ":wqall<CR>"]) {
      const t = one(true);
      const { v, w } = vim("a‖bc", t.store);
      v.keys(line);
      expect(w.calls).toEqual(["wall"]);
      expect(t.sent).toEqual([
        ["close", "editor:1", "--scope", "kind", "--top"],
      ]);
    }
  });

  it(":wqa! writes with !", () => {
    const t = one(true);
    const { v, w } = vim("a‖bc", t.store);
    v.keys(":wqa!<CR>");
    expect(w.calls).toEqual(["wall!"]);
    // What was typed while the write was under way is not dropped by it.
    expect(t.sent).toEqual([["close", "editor:1", "--scope", "kind", "--top"]]);
  });

  it("a write that fails closes nothing", () => {
    const t = one(true);
    const { v } = vim("a‖bc", t.store, writer(true));
    v.keys(":xa<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(t.sent).toEqual([]);
  });
});

describe("the buffer's modified state as its text has it now", () => {
  it(":x writes a change made before it on the same line", () => {
    const ref: { buffer?: StringBuffer; saved?: number } = {};
    const t = new FakeTree(oneWindow("a"));
    const text = {
      get modified() {
        return ref.buffer?.getAlternativeVersionId() !== ref.saved;
      },
    };
    const store = new SessionStore(
      ok(updateBuffer(t.store.state, 1, { text })),
    );
    const { v, w } = vim("a‖bc", store);
    ref.buffer = v.buffer;
    ref.saved = v.buffer.getAlternativeVersionId();
    v.keys(":s/a/A/ | x<CR>");
    expect(w.calls).toEqual(["write"]);
  });
});

describe(":restart", () => {
  it("restarts the Editor: one effect, the session kept as it is", () => {
    const t = one(true);
    const { v } = vim("a‖bc", t.store);
    const before = t.store.state;
    v.keys(":restart<CR>");
    expect(v.engine.lastFailed).toBe(false);
    expect(t.store.effects).toEqual([{ type: "restartEditor" }]);
    expect(t.store.state).toBe(before);
    v.keys(":restart x<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E488");
  });
});
