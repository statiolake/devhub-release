import { aTreeTab, aTreePane } from "../../../session/treeTabs.testKit";
import { aPtyId } from "../../../../model/ids.testKit";
import { describe, expect, it } from "vitest";
import { setModified } from "../../../session/session.testKit";
import type { TreeTabs } from "../../../session/treeTabs";
import { FakeTree, oneWindow, aWindow } from "../../tree.testKit";
import { vim as harness } from "../../vim.testKit";

const terminal = (id: string, label: string) =>
  aTreePane(id, { kind: "terminal", ptyId: aPtyId(id) }, label);

/** Four tabs, the third (index 2) on screen; window 1 is in the third. */
const FOUR: TreeTabs = {
  tabs: [
    aTreeTab(terminal("%1", "zsh")),
    aTreeTab(aTreePane("%2", { kind: "browser" }, "docs")),
    aTreeTab(
      aTreePane("%3", { kind: "editor" }, "a", aWindow(1)),
      terminal("%4", "make"),
    ),
    aTreeTab(terminal("%5", "git")),
  ],
  active: 2,
};

function four(): FakeTree {
  const t = new FakeTree(oneWindow("a"));
  t.tabs = FOUR;
  return t;
}

const vim = (text: string, t: FakeTree) => harness(text, { session: t.store });

describe(":tabnew :tabe", () => {
  it("make a tab with a window on a new buffer, or on the file", async () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabnew<CR>");
    expect(t.last).toEqual([
      "tab",
      "new",
      "--kind",
      "editor",
      "--buffer",
      "2",
      "--focus",
    ]);
    expect(t.store.state.buffers.get(2)?.kind).toBe("untitled");
    await t.answer();
    v.keys(":tabe f.txt<CR>");
    expect(t.last).toEqual([
      "tab",
      "new",
      "--kind",
      "editor",
      "--buffer",
      "3",
      "--focus",
    ]);
    expect(t.store.state.buffers.get(3)?.file?.path).toBe("/work/f.txt");
  });

  it("% expands in the file argument, and a # with no such buffer is E194", async () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabe %.bak<CR>");
    expect(t.store.state.buffers.get(2)?.file?.path).toBe("/work/a.bak");
    await t.answer();
    v.keys(":tabnew #9<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E194");
    expect(t.sent).toHaveLength(1);
  });

  it("a number before it is not taken: the tree puts the new tab last", () => {
    const t = four();
    vim("a‖bc", t).keys(":0tabnew<CR>");
    expect(t.last?.slice(0, 2)).toEqual(["tab", "new"]);
  });

  it("run once with N cursors", () => {
    const t = four();
    vim("|a|b|c", t).keys(":tabnew<CR>");
    expect(t.sent).toHaveLength(1);
  });
});

describe(":tabn :tabp :tabN :tabfir :tabr :tabl", () => {
  it("each names the tab the tree shows", async () => {
    for (const [line, words] of [
      [":tabn<CR>", ["tab", "next"]],
      [":tabp<CR>", ["tab", "prev"]],
      [":tabN<CR>", ["tab", "prev"]],
      [":tabn 2<CR>", ["tab", "2"]],
      [":tabp 3<CR>", ["tab", "4"]],
      [":tabN 2<CR>", ["tab", "1"]],
      [":tabfir<CR>", ["tab", "1"]],
      [":tabr<CR>", ["tab", "1"]],
      [":tabl<CR>", ["tab", "4"]],
    ] as const) {
      const t = four();
      vim("a‖bc", t).keys(line);
      expect(t.sent, line).toEqual([words]);
      await t.answer();
    }
  });

  it(":tabn N of a tab that is not there, or not a number, fails and sends nothing", () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabn 9<CR>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys(":tabn x<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(t.sent).toEqual([]);
  });

  it("run once with N cursors", () => {
    const t = four();
    vim("|a|b|c", t).keys(":tabn<CR>");
    expect(t.sent).toEqual([["tab", "next"]]);
  });
});

describe(":tabc", () => {
  it("closes the panes of a tab through the one close rule", async () => {
    for (const [line, words] of [
      [":tabc<CR>", ["close", "%3", "--scope", "tab"]],
      [":tabc!<CR>", ["close", "%3", "--scope", "tab", "--force"]],
      [":tabc 1<CR>", ["close", "%1", "--scope", "tab"]],
      [":tabc $<CR>", ["close", "%5", "--scope", "tab"]],
      [":tabc -<CR>", ["close", "%2", "--scope", "tab"]],
    ] as const) {
      const t = four();
      vim("a‖bc", t).keys(line);
      expect(t.sent, line).toEqual([words]);
      await t.answer();
    }
  });

  it("a tab that is not there is E474, and nothing is sent", () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabc 7<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E474");
    expect(t.sent).toEqual([]);
  });

  it("a refusal is the tree's words, and closes nothing", async () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabc<CR>");
    await t.refuse(
      "nothing was closed: %4 (make): a program is running. --force closes it anyway.",
    );
    expect(JSON.stringify(v.engine.message)).toContain("a program is running");
    expect(t.store.state.windows.has(aWindow(1))).toBe(true);
  });
});

describe(":tabm :tabs", () => {
  it(":tabm moves the tab on screen", async () => {
    for (const [line, words] of [
      [":tabm 0<CR>", ["tab", "move", "1"]],
      [":tabm<CR>", ["tab", "move", "4"]],
      [":tabm $<CR>", ["tab", "move", "4"]],
      [":tabm +1<CR>", ["tab", "move", "4"]],
      [":tabm -2<CR>", ["tab", "move", "1"]],
      [":tabm 1<CR>", ["tab", "move", "2"]],
    ] as const) {
      const t = four();
      vim("a‖bc", t).keys(line);
      expect(t.sent, line).toEqual([words]);
      await t.answer();
    }
  });

  it(":tabm past an end is E474", () => {
    const t = four();
    const v = vim("a‖bc", t);
    v.keys(":tabm +2<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(t.sent).toEqual([]);
  });

  it(":tabs lists every tab and what is in it, the keyboard's place marked, a modified window +", () => {
    const t = four();
    t.store.update((s) => setModified(s, 1, true));
    const v = vim("a‖bc", t);
    v.keys(":tabs<CR>");
    const text = JSON.stringify(v.engine.message);
    expect(text).toContain("タブページ 1");
    expect(text).toContain("タブページ 4");
    expect(text).toContain(">+  a");
    expect(text).toContain("    make");
    expect(text).toContain("    docs");
  });
});
