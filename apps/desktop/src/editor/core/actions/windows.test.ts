import { describe, expect, it } from "vitest";
import { setModified } from "../../session/session.testKit";
import { bufferOf, currentWindow } from "../../session/model";
import { FakeTree, oneWindow, splitWords, aWindow } from "../tree.testKit";
import { vim as plainVim, type VimOptions } from "../vim.testKit";
import { VIM_WINDOW_ENTRIES } from "../windowKeys.testKit";

const vim = (notation: string, options: VimOptions = {}) =>
  plainVim(notation, { ...options, entries: VIM_WINDOW_ENTRIES });

function tree(): FakeTree {
  return new FakeTree(oneWindow("a"));
}

const TABLE: readonly (readonly [string, readonly string[]])[] = [
  ["<C-w>w", ["focus", "next"]],
  ["<C-w><C-w>", ["focus", "next"]],
  ["<C-w>W", ["focus", "prev"]],
  ["<C-w>p", ["focus", "back"]],
  ["<C-w>t", ["focus", "first"]],
  ["<C-w>b", ["focus", "last"]],
  ["<C-w>h", ["go", "left"]],
  ["<C-w>j", ["go", "down"]],
  ["<C-w>k", ["go", "up"]],
  ["<C-w>l", ["go", "right"]],
  ["<C-w>H", ["move", `editor:${aWindow(1)}`, "left"]],
  ["<C-w>J", ["move", `editor:${aWindow(1)}`, "down"]],
  ["<C-w>K", ["move", `editor:${aWindow(1)}`, "up"]],
  ["<C-w>L", ["move", `editor:${aWindow(1)}`, "right"]],
  ["<C-w>T", ["move", `editor:${aWindow(1)}`, "new-tab"]],
  ["<C-w>x", ["swap", `editor:${aWindow(1)}`]],
  ["<C-w>r", ["rotate", `editor:${aWindow(1)}`]],
  ["<C-w>R", ["rotate", `editor:${aWindow(1)}`, "--reverse"]],
  ["<C-w>=", ["equalize"]],
  ["<C-w>+", ["resize", `editor:${aWindow(1)}`, "--height", "+1"]],
  ["3<C-w>-", ["resize", `editor:${aWindow(1)}`, "--height", "-3"]],
  ["<C-w>_", ["resize", `editor:${aWindow(1)}`, "--height", "99%"]],
  ["10<C-w>_", ["resize", `editor:${aWindow(1)}`, "--height", "10"]],
  ["2<C-w>>", ["resize", `editor:${aWindow(1)}`, "--width", "+2"]],
  ["<C-w><lt>", ["resize", `editor:${aWindow(1)}`, "--width", "-1"]],
  ["<C-w>|", ["resize", `editor:${aWindow(1)}`, "--width", "99%"]],
  ["<C-w>s", splitWords("down", 1)],
  ["5<C-w>v", splitWords("right", 1, ["--focus", "--size", "5"])],
  ["<C-w>c", ["close", `editor:${aWindow(1)}`, "--top"]],
  ["<C-w>q", ["close", `editor:${aWindow(1)}`, "--top"]],
];

describe("CTRL-W: the tree's pane commands", () => {
  for (const [keys, words] of TABLE) {
    it(`${keys} sends pane ${words.join(" ")}`, () => {
      const t = tree();
      vim("a‖bc", { session: t.store }).keys(keys);
      expect(t.sent).toEqual([words]);
    });
  }

  it("n splits on a new empty buffer, loaded first", () => {
    const t = tree();
    vim("a‖bc", { session: t.store }).keys("<C-w>n");
    expect(t.last).toContain("--buffer");
    expect(t.last?.[t.last.indexOf("--buffer") + 1]).toBe("2");
    expect(bufferOf(t.store.state, 2)).toMatchObject({
      kind: "untitled",
      loaded: true,
    });
  });

  it("runs once with N cursors", () => {
    const t = tree();
    const v = vim("|a|b|c", { session: t.store });
    v.keys("<C-w>s");
    expect(t.sent).toHaveLength(1);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-W: what is typed after waits for the tree", () => {
  it("keys typed before the answer act once it has come, in order", async () => {
    const t = tree();
    const v = vim("a‖bc", { session: t.store });
    v.keys("<C-w>sifoo<Esc>");
    // Held: nothing typed yet.
    expect(v.buffer.getValue()).toBe("abc");
    await t.made();
    expect(currentWindow(t.store.state).id).toBe(aWindow(2));
    expect(v.buffer.getValue()).toBe("afoobc");
    expect(v.mode).toBe("normal");
  });

  it("a second window key typed ahead goes once the first has its answer, not refused", async () => {
    const t = tree();
    const v = vim("a‖bc", { session: t.store });
    v.keys("<C-w>s<C-w>l");
    expect(t.sent).toHaveLength(1);
    await t.answer();
    expect(t.sent).toEqual([t.sent[0], ["go", "right"]]);
    await t.answer();
    expect(v.engine.message?.error).not.toBe(true);
  });

  it("inside a macro: the rest of the register runs after the answer", async () => {
    const t = tree();
    const v = vim("a‖bc", { session: t.store });
    v.keys("qq<C-w>lix<Esc>q");
    await t.answer();
    expect(v.buffer.getValue()).toBe("axbc");
    v.keys("@q");
    expect(t.sent).toHaveLength(2);
    expect(v.buffer.getValue()).toBe("axbc");
    await t.answer();
    expect(v.buffer.getValue()).toBe("axxbc");
  });

  it("a refusal is the command's error, and what was typed after it is dropped", async () => {
    const t = tree();
    const v = vim("a‖bc", { session: t.store });
    v.keys("<C-w>cix<Esc>");
    await t.refuse("nothing was closed: %2 (zsh): a command runs");
    expect(v.engine.message?.error).toBe(true);
    expect(v.engine.message?.text).toContain("a command runs");
    expect(v.buffer.getValue()).toBe("abc");
  });

  it("CTRL-W q on the last window of a modified buffer: the Editor's E37 at once, nothing sent", () => {
    const t = tree();
    t.store.update((s) => setModified(s, 1, true));
    const v = vim("a‖bc", { session: t.store });
    v.keys("<C-w>q");
    expect(v.engine.message?.code).toBe("E37");
    expect(t.sent).toEqual([]);
  });
});
