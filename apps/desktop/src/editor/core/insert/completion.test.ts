/**
 * LS10: insert mode's completion keys over the menu port, `'autocomplete'`
 * and trigger characters, and the accepted text in the insert log.
 */

import { describe, expect, it } from "vitest";
import type { Feature } from "../languageFeatures";
import { FakeLanguageFeatures, FakeMenu } from "../testing/languageFeatures";
import { vim } from "../testing/vim";
import { acceptedLog } from "./completion";

function setup(
  notation: string,
  provided: readonly Feature[] = ["completion"],
  options: Record<string, boolean | string> = {},
) {
  const menu = new FakeMenu();
  const features = new FakeLanguageFeatures(new Set(provided));
  const v = vim(notation, {
    options: { filetype: "rust", ...options },
    language: { menu, features },
  });
  menu.typing = v.view.insert;
  return { v, menu, features };
}

describe("the completion keys", () => {
  it("<C-x><C-o> <C-n> <C-p> open the menu, and move it while it is open", () => {
    const { v, menu } = setup("|", ["completion"], { autocomplete: false });
    v.keys("i<C-x><C-o><C-n><C-n><C-p>");
    expect(menu.done).toEqual(["open", "move 1", "move 1", "move -1"]);
    v.keys("<C-e><C-p>");
    expect(menu.done.slice(4)).toEqual(["cancel", "open"]);
  });

  it("say there is no server without one, and type nothing", () => {
    const { v, menu } = setup("|a", []);
    v.keys("i<C-n>");
    expect(v.engine.message?.text).toBe(
      "E: no language server for rust provides completion",
    );
    expect(menu.done).toEqual([]);
    v.keys("<Esc>").is("|a");
  });

  it("<C-y> and <C-e> with the menu shown accept and cancel; hidden, copy a character", () => {
    const { v, menu } = setup("ab\n|c", ["completion"], {
      autocomplete: false,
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
      autocomplete: false,
    });
    menu.selected = false;
    v.keys("A<C-n><C-y>x<Esc>j.");
    expect(v.buffer.getValue()).toBe("ab\ncxx");
  });
});

describe("the accepted item in the insert log", () => {
  it("`.` types the item again, the prefix replaced, without the menu", () => {
    const { v, menu } = setup("|\n\n", ["completion"], {
      autocomplete: false,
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
      autocomplete: false,
    });
    menu.item = { text: "Bar", before: "fo", after: "" };
    v.keys("ifo<C-n><C-y><Esc>");
    expect(v.buffer.getValue()).toBe("Bar\n\n");
    v.keys("j.");
    expect(v.buffer.getValue()).toBe("Bar\nBar\n");
  });

  it("N cursors: the item at each, and `.` types it again at each", () => {
    const { v, menu } = setup("|\n|\n\n\n", ["completion"], {
      autocomplete: false,
    });
    menu.item = { text: "foo", before: "fo", after: "" };
    v.keys("ifo<C-n><C-y><Esc>");
    expect(v.buffer.getValue()).toBe("foo\nfoo\n\n\n");
    v.keys("jj.");
    expect(v.buffer.getValue()).toBe("foo\nfoo\nfoo\nfoo\n");
  });

  it("a macro replays the keys, which find the menu hidden", () => {
    const { v, menu } = setup("ab\n|c\n", ["completion"], {
      autocomplete: false,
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

describe("'autocomplete' and trigger characters", () => {
  it("a word character typed opens it, once; punctuation does not", () => {
    const { v, menu } = setup("|");
    v.keys("ifo");
    expect(menu.done).toEqual(["open auto"]);
    v.keys("<C-e> (");
    expect(menu.done).toEqual(["open auto", "cancel"]);
    v.keys("x");
    expect(menu.done.at(-1)).toBe("open auto");
  });

  it("a trigger character opens it even while it is open, with the trigger", () => {
    const { v, menu, features } = setup("|");
    features.triggers = { completion: ["."] };
    v.keys("ia.");
    expect(menu.done).toEqual(["open auto", "open auto trigger ."]);
  });

  it("an IME commit opens it", () => {
    const { v, menu } = setup("|");
    v.keys("i").commit("あ");
    expect(menu.done).toEqual(["open auto"]);
  });

  it("off, or without a server, or not typed, nothing opens it", () => {
    const off = setup("|", ["completion"], { autocomplete: false });
    off.features.triggers = { completion: ["."] };
    off.v.keys("ia.b");
    expect(off.menu.done).toEqual([]);
    const none = setup("|", []);
    none.v.keys("iab");
    expect(none.menu.done).toEqual([]);
    const fed = setup("|");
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
    const { v, menu } = setup("|");
    v.keys("ia<Esc>");
    expect(menu.done).toEqual(["open auto", "cancel"]);
    expect(menu.shown).toBe(false);
  });
});
