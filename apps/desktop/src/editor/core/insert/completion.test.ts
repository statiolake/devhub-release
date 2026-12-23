/**
 * Insert mode's completion keys over the menu port, `editor.completion.auto`
 * and trigger characters, and the accepted text in the insert log.
 */

import { describe, expect, it } from "vitest";
import type { Feature } from "../../../model/languageRequests";
import { FakeLanguageFeatures, FakeMenu } from "../languageFeatures.testKit";
import { vim, type VimOptions } from "../vim.testKit";
import { acceptedLog } from "./completion";

function setup(
  notation: string,
  provided: readonly Feature[] = ["completion"],
  options: Record<string, boolean | string> = {},
  bindings: VimOptions["bindings"] = undefined,
) {
  const menu = new FakeMenu();
  const features = new FakeLanguageFeatures(new Set(provided));
  const v = vim(notation, {
    options: { "editor.language": "rust", ...options },
    language: { menu, features },
    ...(bindings === undefined ? {} : { bindings }),
  });
  menu.typing = v.view.insert;
  return { v, menu, features };
}

describe("the completion keys", () => {
  it("open it with the documentation beside it unless editor.completion.documentation is off", () => {
    const shown = setup("|");
    shown.v.keys("i<C-x><C-o>");
    expect(shown.menu.done).toEqual(["open"]);
    const bare = setup("|", ["completion"], {
      "editor.completion.documentation": false,
    });
    bare.v.keys("i<C-n>");
    expect(bare.menu.done).toEqual(["open nopopup"]);
    bare.v.keys("<Esc>:set editor.completion.documentation popup<CR>");
    expect(bare.v.engine.message?.error).toBe(true);
  });

  it("open it with nothing selected by default; editor.completion.preselect selects the first", () => {
    const none = setup("|");
    none.v.keys("i<C-n>");
    expect(none.menu.done).toEqual(["open"]);
    none.v.keys("<Esc>:set editor.completion.preselect<CR>");
    expect(none.v.engine.message?.text).toBe(
      "editor.completion.preselect = false（デフォルト）",
    );
    const first = setup("|", ["completion"], {
      "editor.completion.preselect": true,
    });
    first.v.keys("i<C-x><C-o>");
    expect(first.menu.done).toEqual(["open preselect"]);
  });

  it("<C-x><C-o> <C-n> <C-p> open the menu, and move it while it is open", () => {
    const { v, menu } = setup("|", ["completion"], {
      "editor.completion.auto": false,
    });
    v.keys("i<C-x><C-o><C-n><C-n><C-p>");
    expect(menu.done).toEqual(["open", "move 1", "move 1", "move -1"]);
    v.keys("<C-e><C-p>");
    expect(menu.done.slice(4)).toEqual(["cancel", "open"]);
  });

  it("say there is no server without one, and type nothing", () => {
    const { v, menu } = setup("|a", []);
    v.keys("i<C-n>");
    expect(v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれも補完を提供していません",
    );
    expect(menu.done).toEqual([]);
    v.keys("<Esc>").is("|a");
  });

  it("<C-y> and <C-e> with the menu shown accept and cancel; hidden, copy a character", () => {
    const { v, menu } = setup("ab\n|c", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "xyz", before: "", after: "" };
    v.keys("A<C-n><C-y>");
    expect(v.buffer.getValue()).toBe("ab\ncxyz");
    // Below is nothing to copy.
    v.keys("<C-e>");
    expect(v.buffer.getValue()).toBe("ab\ncxyz");
    v.keys("<C-y><Esc>");
    expect(v.buffer.getValue()).toBe("ab\ncxyz");
    expect(menu.done).toEqual(["open", "accept"]);
  });

  it("<C-y> with no item selected fails and logs nothing", () => {
    const { v, menu } = setup("ab\n|c", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.selected = false;
    v.keys("A<C-n><C-y>x<Esc>j.");
    expect(v.buffer.getValue()).toBe("ab\ncxx");
  });
});

describe("<CR> with the menu shown", () => {
  it("is a line break while no item is selected: an item nobody chose is never typed", () => {
    const { v, menu } = setup("|", ["completion"], {
      "editor.completion.auto": true,
    });
    menu.item = { text: "wall", before: "w", after: "" };
    v.keys("iw");
    expect(menu.shown).toBe(true);
    menu.selected = false;
    v.keys("<CR>x<Esc>");
    expect(v.buffer.getValue()).toBe("w\nx");
    expect(menu.done).not.toContain("accept");
  });

  it("accepts the item selected, without a line break, as Vim's popupmenu keys", () => {
    const { v, menu } = setup("|", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "foo", before: "fo", after: "" };
    v.keys("ifo<C-n><C-n><CR>(<Esc>");
    expect(v.buffer.getValue()).toBe("foo(");
    expect(menu.done).toEqual(["open", "move 1", "accept"]);
  });
});

describe("the menu's commands in the completion place", () => {
  const TAB = [
    { keys: "<Tab>", in: "completion", command: "insert:acceptCompletion" },
  ] as const;

  it("<Tab> bound to acceptCompletion takes the first item when none is selected", () => {
    const { v, menu } = setup("|", ["completion"], {}, TAB);
    expect(v.keybindingProblems).toEqual([]);
    menu.item = { text: "foo", before: "fo", after: "" };
    v.keys("ifo<C-x><C-o>");
    menu.selected = false;
    v.keys("<Tab>(<Esc>");
    expect(v.buffer.getValue()).toBe("foo(");
    expect(menu.done).toEqual(["open", "move 1", "accept"]);
  });

  it("<Tab> bound there keeps insert mode's <Tab> while the menu is hidden", () => {
    const { v, menu } = setup("|", ["completion"], {}, TAB);
    v.keys("i<Tab>x<Esc>");
    expect(v.buffer.getValue()).toBe("    x");
    expect(menu.done).toEqual([]);
  });

  it("cancelCompletion closes the menu and types nothing", () => {
    const { v, menu } = setup("|", ["completion"], {}, [
      { keys: "<C-g>", in: "completion", command: "insert:cancelCompletion" },
    ]);
    v.keys("ia<C-x><C-o><C-g>b<Esc>");
    expect(v.buffer.getValue()).toBe("ab");
    expect(menu.done).toEqual(["open", "cancel"]);
  });

  it("a key of completion may not be a prefix of insert mode's, nor a plain character", () => {
    const { v } = setup("|", ["completion"], {}, [
      { keys: "<C-x>", in: "completion", command: "insert:acceptCompletion" },
      { keys: "a", in: "completion", command: "insert:acceptCompletion" },
    ]);
    expect(v.keybindingProblems).toHaveLength(2);
  });
});

describe("the accepted item in the insert log", () => {
  it("`.` types the item again, the prefix replaced, without the menu", () => {
    const { v, menu } = setup("|\n\n", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "foo", before: "fo", after: "" };
    v.keys("ifo<C-n><C-n><C-y>(<Esc>");
    expect(v.buffer.getValue()).toBe("foo(\n\n");
    v.keys("j.");
    expect(v.buffer.getValue()).toBe("foo(\nfoo(\n");
    expect(menu.done).toEqual(["open", "move 1", "accept"]);
    // `".` is the text as typed.
    v.keys('j".p');
    expect(v.buffer.getLineContent(3)).toBe("foo(");
  });

  it("is logged as what it adds to the prefix, as Vim's redo has it", () => {
    expect(acceptedLog({ text: "fooBar", before: "fo", after: "" })).toEqual([
      { commit: "oBar" },
    ]);
    expect(acceptedLog({ text: "fo", before: "fo", after: "" })).toEqual([]);
  });

  it("else as <BS> for the prefix and <Del> for what it replaced after", () => {
    expect(acceptedLog({ text: "a\nb", before: "xé", after: "y" })).toEqual([
      { key: "<BS>" },
      { key: "<BS>" },
      { key: "<Del>" },
      { commit: "a" },
      { key: "<CR>" },
      { commit: "b" },
    ]);
  });

  it("an item that does not go on from the prefix replaces it again", () => {
    const { v, menu } = setup("|\n\n", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "Bar", before: "fo", after: "" };
    v.keys("ifo<C-n><C-y><Esc>");
    expect(v.buffer.getValue()).toBe("Bar\n\n");
    v.keys("j.");
    expect(v.buffer.getValue()).toBe("Bar\nBar\n");
  });

  it("N cursors: the item at each, and `.` types it again at each", () => {
    const { v, menu } = setup("|\n|\n\n\n", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "foo", before: "fo", after: "" };
    v.keys("ifo<C-n><C-y><Esc>");
    expect(v.buffer.getValue()).toBe("foo\nfoo\n\n\n");
    v.keys("jj.");
    expect(v.buffer.getValue()).toBe("foo\nfoo\nfoo\nfoo\n");
  });

  it("a macro replays the keys, which find the menu hidden", () => {
    const { v, menu } = setup("ab\n|c\n", ["completion"], {
      "editor.completion.auto": false,
    });
    menu.item = { text: "z", before: "", after: "" };
    v.keys("qqA<C-n><C-y><Esc>q");
    expect(v.buffer.getValue()).toBe("ab\ncz\n");
    // Fed, <C-n> opens nothing to see, and <C-y> copies from above.
    v.keys("j@q");
    expect(v.buffer.getLineContent(3)).toBe("c");
    expect(menu.done).toEqual(["open", "accept"]);
  });
});

/** `editor.completion.auto` on (Neovim's default is off). */
const ON = { "editor.completion.auto": true };

describe("editor.completion.auto and trigger characters", () => {
  it("is off by default, as in Neovim: typing opens nothing", () => {
    const { v, menu, features } = setup("|");
    features.triggers = { completion: ["."] };
    v.keys("ifo.");
    expect(menu.done).toEqual([]);
  });

  it("a word character typed opens it, once; punctuation does not", () => {
    const { v, menu } = setup("|", ["completion"], ON);
    v.keys("ifo");
    expect(menu.done).toEqual(["open auto"]);
    v.keys("<C-e> (");
    expect(menu.done).toEqual(["open auto", "cancel"]);
    v.keys("x");
    expect(menu.done.at(-1)).toBe("open auto");
  });

  it("a trigger character opens it even while it is open, with the trigger", () => {
    const { v, menu, features } = setup("|", ["completion"], ON);
    features.triggers = { completion: ["."] };
    v.keys("ia.");
    expect(menu.done).toEqual(["open auto", "open auto trigger ."]);
  });

  it("an IME commit opens it", () => {
    const { v, menu } = setup("|", ["completion"], ON);
    v.keys("i").commit("あ");
    expect(menu.done).toEqual(["open auto"]);
  });

  it("off, or without a server, or not typed, nothing opens it", () => {
    const off = setup("|", ["completion"], { "editor.completion.auto": false });
    off.features.triggers = { completion: ["."] };
    off.v.keys("ia.b");
    expect(off.menu.done).toEqual([]);
    const none = setup("|", [], ON);
    none.v.keys("iab");
    expect(none.menu.done).toEqual([]);
    const fed = setup("|", ["completion"], ON);
    fed.v.keys(":normal iab<CR>");
    expect(fed.menu.done).toEqual([]);
    fed.v.keys("A");
    fed.menu.shown = false;
    fed.v.keys("c<Esc>");
    expect(fed.menu.done).toEqual(["open auto", "cancel"]);
    fed.menu.done.length = 0;
    fed.v.keys(".");
    expect(fed.menu.done).toEqual([]);
  });

  it("leaving insert mode closes it", () => {
    const { v, menu } = setup("|", ["completion"], ON);
    v.keys("ia<Esc>");
    expect(menu.done).toEqual(["open auto", "cancel"]);
    expect(menu.shown).toBe(false);
  });
});
