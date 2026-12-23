import { jumpList } from "../jumps";
import { VIM_WINDOW_ENTRIES } from "../windowKeys.testKit";
import { machineFile } from "../../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { editBuffer } from "../../session/buffers";
import { SessionStore } from "../../session/host";
import {
  currentBuffer,
  currentWindow,
  withWindow,
  type Session,
  type SessionStep,
} from "../../session/model";
import { openPath } from "../../session/open";
import type { TreeTabs } from "../../session/treeTabs";
import { FakeTree, oneWindow } from "../tree.testKit";
import { vim } from "../vim.testKit";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Buffers 1..3 (a, b, c) in one window showing the first. */
function store(): SessionStore {
  let s = oneWindow("a");
  s = must(openPath(s, { file: machineFile("b") }));
  s = must(openPath(s, { file: machineFile("c") }));
  s = must(editBuffer(s, { buffer: 1 }));
  s = withWindow(s, { ...currentWindow(s), alternate: undefined });
  return new SessionStore({ session: s, effects: [] });
}

const shown = (s: SessionStore) => currentBuffer(s.state).number;

/** Three tabs of the tree, the first on screen. */
function three(): FakeTree {
  const t = new FakeTree(oneWindow("a"));
  const tab = (id: string) => ({
    panes: [{ id, of: "terminal" as const, page: id, label: id }],
    focused: id,
  });
  const tabs: TreeTabs = { tabs: [tab("%1"), tab("%2"), tab("%3")], active: 0 };
  t.tabs = tabs;
  return t;
}

describe("gt gT", () => {
  it("show the next and previous tab of the tree, which goes round the ends", async () => {
    const t = three();
    const v = vim("a‖bc", { session: t.store, entries: VIM_WINDOW_ENTRIES });
    v.keys("gt");
    expect(t.last).toEqual(["tab", "next"]);
    await t.answer();
    v.keys("gT");
    expect(t.last).toEqual(["tab", "prev"]);
  });

  it("{N}gt shows tab N, {N}gT N tabs back, round; a tab that is not there beeps", async () => {
    const t = three();
    const v = vim("a‖bc", { session: t.store, entries: VIM_WINDOW_ENTRIES });
    v.keys("3gt");
    expect(t.last).toEqual(["tab", "3"]);
    await t.answer();
    v.keys("2gT");
    expect(t.last).toEqual(["tab", "2"]);
    await t.answer();
    v.keys("4gt");
    expect(t.sent).toHaveLength(2);
    expect(v.engine.message).toBeUndefined();
  });

  it("run once with N cursors", () => {
    const t = three();
    const v = vim("|a|b|c", { session: t.store, entries: VIM_WINDOW_ENTRIES });
    v.keys("gt");
    expect(t.sent).toEqual([["tab", "next"]]);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("]b [b ]B [B", () => {
  it("step through the listed buffers, round the ends, with a count", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]b");
    expect(shown(s)).toBe(2);
    v.keys("]b]b");
    expect(shown(s)).toBe(1);
    v.keys("[b");
    expect(shown(s)).toBe(3);
    v.keys("2[b");
    expect(shown(s)).toBe(1);
    v.keys("2]b");
    expect(shown(s)).toBe(3);
  });

  it("]B and [B go to the last and first listed buffer", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]B");
    expect(shown(s)).toBe(3);
    v.keys("[B");
    expect(shown(s)).toBe(1);
  });

  it("make the buffer left the alternate", () => {
    const s = store();
    vim("a‖bc", { session: s }).keys("]b");
    expect(currentWindow(s.state).alternate).toBe(1);
  });

  it("are jumps, as :bn and :b are: CTRL-O comes back", () => {
    for (const keys of ["]b", "]B", "3<C-^>"]) {
      const v = vim("a‖bc", { session: store() }).keys(keys);
      expect(v.services?.state.get(jumpList, 1).entries).toMatchObject([
        { buffer: 1 },
      ]);
    }
  });

  it("run once with N cursors", () => {
    const s = store();
    const v = vim("|a|b|c", { session: s });
    v.keys("]b");
    expect(shown(s)).toBe(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-^", () => {
  it("toggles to the alternate buffer and back", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]b");
    v.keys("<C-^>");
    expect(shown(s)).toBe(1);
    v.keys("<C-^>");
    expect(shown(s)).toBe(2);
  });

  it("fails with E23 when there is no alternate buffer", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-^>");
    expect(v.engine.message).toEqual({
      text: "E23: 直前のファイルがありません",
      error: true,
    });
    expect(shown(s)).toBe(1);
  });

  it("{N}CTRL-^ edits buffer N; E86 when it does not exist", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("3<C-^>");
    expect(shown(s)).toBe(3);
    v.keys("9<C-^>");
    expect(v.engine.message).toEqual({
      text: "E86: バッファ 9 はありません",
      error: true,
    });
    expect(shown(s)).toBe(3);
  });

  it("runs once with N cursors", () => {
    const s = store();
    const v = vim("|a|b|c", { session: s });
    v.keys("]b<C-^>");
    expect(shown(s)).toBe(1);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});
