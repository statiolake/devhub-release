/**
 * Ghost text in insert mode over the `InlineSuggestions` port: asked
 * by typing, its keys, cancelled by a move and by leaving insert mode, and
 * the accepted text in the insert log.
 */

import { describe, expect, it } from "vitest";
import type { Feature } from "../../../model/languageRequests";
import { FakeInline, FakeLanguageFeatures } from "../languageFeatures.testKit";
import { vim } from "../vim.testKit";

function setup(
  notation: string,
  provided: readonly Feature[] = ["inlineCompletion"],
) {
  const inline = new FakeInline();
  const features = new FakeLanguageFeatures(new Set(provided));
  const v = vim(notation, {
    options: { "editor.language": "rust", "editor.insert_spaces": false },
    language: { inline, features },
  });
  inline.typing = v.view.insert;
  return { v, inline, features };
}

describe("asking for ghost text", () => {
  it("is each character a person types in insert mode, with one cursor and a server", () => {
    const { v, inline } = setup("|");
    v.keys("iab");
    expect(inline.done).toEqual(["request", "request"]);
    v.commit("あ");
    expect(inline.done.at(-1)).toBe("request");
  });

  it("is nothing without a server, fed, or with two cursors", () => {
    const none = setup("|", []);
    none.v.keys("iab");
    expect(none.inline.done).toEqual([]);
    const fed = setup("|");
    fed.v.keys(":normal iab<CR>");
    expect(fed.inline.done).toEqual([]);
    const two = setup("|\n|");
    two.v.keys("iab");
    expect(two.inline.done).toEqual([]);
  });
});

describe("the ghost text's keys", () => {
  it("<Tab> accepts it, and `.` types the text again without asking", () => {
    const { v, inline } = setup("|\n\n");
    v.keys("ihel");
    inline.text = "lo world";
    v.keys("<Tab><Esc>");
    expect(v.buffer.getValue()).toBe("hello world\n\n");
    expect(inline.done.filter((one) => one !== "request")).toEqual([
      "accept all",
    ]);
    inline.done.length = 0;
    v.keys("j.");
    expect(v.buffer.getValue()).toBe("hello world\nhello world\n");
    expect(inline.done).toEqual([]);
  });

  it("<D-Right> accepts a word of it, logged, the rest still shown", () => {
    const { v, inline } = setup("|\n\n");
    v.keys("ia");
    inline.text = "b c";
    inline.item = { text: "b ", before: "", after: "" };
    v.keys("<D-Right>");
    expect(inline.shown()).toBe(true);
    v.keys("<C-]><Esc>");
    expect(v.buffer.getValue()).toBe("ab \n\n");
    expect(inline.done.filter((one) => one !== "request")).toEqual([
      "accept word",
      "dismiss",
    ]);
    v.keys("j.");
    expect(v.buffer.getValue()).toBe("ab \nab \n");
  });

  it("<D-Right> with none shown types nothing", () => {
    const { v } = setup("a|");
    v.keys("a<D-Right>b<Esc>").is("a|b");
  });

  it("<M-]> <D-]> <M-[> <D-[> cycle, and say when no server gives any", () => {
    const { v, inline } = setup("|");
    v.keys("i<M-]><D-]><M-[><D-[>");
    expect(inline.done).toEqual(["cycle 1", "cycle 1", "cycle -1", "cycle -1"]);
    const none = setup("|", []);
    none.v.keys("i<M-]>");
    expect(none.v.engine.message?.text).toBe(
      "E: rust の言語サーバーはどれもインライン補完を提供していません",
    );
  });

  it("<C-]> dismisses it", () => {
    const { v, inline } = setup("|");
    v.keys("ia");
    inline.text = "bc";
    v.keys("<C-]>");
    expect(inline.shown()).toBe(false);
    expect(inline.done.at(-1)).toBe("dismiss");
  });
});

describe("cancelling the ghost text", () => {
  it("a move dismisses it, and its request", () => {
    const { v, inline } = setup("ab|c");
    v.keys("ix");
    inline.text = "yz";
    // A click, or an arrow key Monaco moves by: the view reports the cursor.
    const at = { lineNumber: 1, column: 1 };
    v.engine.handleViewCursors({
      cursors: [{ head: at, anchor: at }],
      primary: 0,
    });
    expect(inline.done).toEqual(["request", "dismiss"]);
  });

  it("leaving insert mode dismisses it", () => {
    const { v, inline } = setup("|");
    v.keys("ix<Esc>");
    expect(inline.done).toEqual(["request", "dismiss"]);
  });

  it("a cycle keeps it", () => {
    const { v, inline } = setup("|");
    v.keys("ix");
    inline.text = "yz";
    v.keys("<M-]>");
    expect(inline.done).toEqual(["request", "cycle 1"]);
  });
});
