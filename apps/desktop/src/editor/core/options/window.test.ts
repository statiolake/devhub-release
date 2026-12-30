import { aWindow } from "../tree.testKit";
import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../builtins";
import { OptionStore } from "../optionStore";
import { StringBuffer } from "../stringBuffer";
import { vim } from "../vim.testKit";

describe("window settings", () => {
  it("have a value per window, a split's copied from its window", () => {
    const store = new OptionStore(builtinRegistry("mac"));
    const b = new StringBuffer("x");
    expect(store.get("editor.wrap", b, aWindow(1))).toBe(true);
    expect(
      store.set("editor.wrap", false, "window", b, aWindow(1)),
    ).toBeUndefined();
    expect(store.get("editor.wrap", b, aWindow(1))).toBe(false);
    expect(store.get("editor.wrap", b, aWindow(2))).toBe(true);
    store.set("editor.scroll_off", 3, "window", b, aWindow(1));
    store.copyWindow(aWindow(1), aWindow(3));
    expect(store.get("editor.wrap", b, aWindow(3))).toBe(false);
    expect(store.get("editor.scroll_off", b, aWindow(3))).toBe(3);
    store.set("editor.scroll_off", 5, "window", b, aWindow(3));
    expect(store.get("editor.scroll_off", b, aWindow(1))).toBe(3);
  });

  it("start as settings.toml says, in every window", () => {
    const store = new OptionStore(builtinRegistry("mac"));
    expect(
      store.setLayers({
        file: {
          global: { "editor.scroll_off": 4, "editor.line_numbers": false },
          languages: {},
        },
        run: { global: {}, languages: {} },
        runRevision: 0,
      }),
    ).toEqual([]);
    const b = new StringBuffer("x");
    expect(store.get("editor.scroll_off", b, aWindow(7))).toBe(4);
    expect(store.get("editor.line_numbers", b, aWindow(7))).toBe(false);
  });

  it("a detached buffer is told of the layers no more (its model is gone)", () => {
    const store = new OptionStore(builtinRegistry("mac"));
    const kept = new StringBuffer("x", { id: 1 });
    const gone = new StringBuffer("y", { id: 2 });
    const told: StringBuffer[] = [];
    for (const b of [kept, gone]) {
      const update = b.updateOptions.bind(b);
      b.updateOptions = (options) => {
        told.push(b);
        update(options);
      };
      store.attach(b);
    }
    store.detach(gone);
    told.length = 0;
    store.setLayers({
      file: { global: {}, languages: {} },
      run: { global: { "editor.tab_width": 6 }, languages: {} },
      runRevision: 0,
    });
    expect(told).toEqual([kept]);
  });

  it(":set sets them in this window", () => {
    const v = vim("|a").keys(
      ":set editor.wrap false | set editor.line_numbers false | set editor.relative_line_numbers true | set editor.show_whitespace true | set editor.cursor_line true | set editor.scroll_off 3<CR>",
    );
    expect(v.engine.message?.text).toBe("editor.scroll_off = 3（このペーン）");
    expect(
      [
        "editor.wrap",
        "editor.line_numbers",
        "editor.relative_line_numbers",
        "editor.show_whitespace",
        "editor.cursor_line",
        "editor.scroll_off",
      ].map((n) => v.option(n)),
    ).toEqual([false, false, true, true, true, 3]);
  });

  it("editor.scroll_off refuses a negative number", () => {
    const v = vim("|a").keys(":set editor.scroll_off -1<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.option("editor.scroll_off")).toBe(0);
  });
});

describe("the file's own facts: editor.line_ending and editor.bom", () => {
  it("editor.line_ending is the buffer's line ends", () => {
    expect(vim("|a\nb").option("editor.line_ending")).toBe("unix");
    const v = vim("|a\r\nb").keys(":set editor.line_ending<CR>");
    expect(v.option("editor.line_ending")).toBe("dos");
    expect(v.engine.message?.text).toBe(
      'editor.line_ending = "dos"（このバッファ）',
    );
  });

  it("is shown, never set", () => {
    const v = vim("|a").keys(":set editor.line_ending dos<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.option("editor.line_ending")).toBe("unix");
    v.keys(":set editor.bom true<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.option("editor.bom")).toBe(false);
  });

  it("editor.bom is what the page provides", () => {
    const store = new OptionStore(builtinRegistry("mac"));
    const b = new StringBuffer("x");
    store.provide("editor.bom", () => true);
    expect(store.get("editor.bom", b)).toBe(true);
  });

  it("settings.toml cannot set them", () => {
    const store = new OptionStore(builtinRegistry("mac"));
    expect(
      store.setLayers({
        file: { global: { "editor.line_ending": "dos" }, languages: {} },
        run: { global: {}, languages: {} },
        runRevision: 0,
      }),
    ).toHaveLength(1);
  });

  it("editor.mark_invisibles is on by default, a global boolean", () => {
    const v = vim("|a");
    expect(v.option("editor.mark_invisibles")).toBe(true);
    v.keys(":set editor.mark_invisibles false<CR>");
    expect(v.option("editor.mark_invisibles")).toBe(false);
  });
});
