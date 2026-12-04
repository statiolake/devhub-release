/** The window options (one value per window, copied to a split) and the file's information options. */

import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../builtins";
import { OptionStore } from "../optionStore";
import { StringBuffer } from "../stringBuffer";
import { vim } from "../testing/vim";

describe("window options", () => {
  it("have a value per window, a split's copied from its window", () => {
    const store = new OptionStore(builtinRegistry());
    const b = new StringBuffer("x");
    expect(store.get("wrap", b, 1)).toBe(true);
    expect(store.set("wrap", false, b, 1)).toBeUndefined();
    expect(store.get("wrap", b, 1)).toBe(false);
    expect(store.get("wrap", b, 2)).toBe(true);
    store.set("scrolloff", 3, b, 1);
    store.copyWindow(1, 3);
    expect(store.get("wrap", b, 3)).toBe(false);
    expect(store.get("scrolloff", b, 3)).toBe(3);
    store.set("scrolloff", 5, b, 3);
    expect(store.get("scrolloff", b, 1)).toBe(3);
  });

  it("start as [editor.options] says, in every window", () => {
    const store = new OptionStore(builtinRegistry());
    expect(store.startup({ so: 4, nu: false })).toEqual([]);
    const b = new StringBuffer("x");
    expect(store.get("scrolloff", b, 7)).toBe(4);
    expect(store.get("number", b, 7)).toBe(false);
  });

  it(":set takes them by name and short name", () => {
    const v = vim("|a").keys(":set nowrap nonu rnu list cul so=3<CR>");
    expect(v.engine.message).toBeUndefined();
    expect(
      [
        "wrap",
        "number",
        "relativenumber",
        "list",
        "cursorline",
        "scrolloff",
      ].map((n) => v.option(n)),
    ).toEqual([false, false, true, true, true, 3]);
  });

  it("scrolloff refuses a negative number", () => {
    const v = vim("|a").keys(":set so=-1<CR>");
    expect(v.engine.message?.text).toMatch(/^E487: /u);
  });
});

describe("the file's information: 'fileformat' and 'bomb'", () => {
  it("'fileformat' is the buffer's line ends", () => {
    expect(vim("|a\nb").option("fileformat")).toBe("unix");
    const v = vim("|a\r\nb").keys(":set ff?<CR>");
    expect(v.option("ff")).toBe("dos");
    expect(v.engine.message?.text).toContain("fileformat=dos");
  });

  it("is shown, never set", () => {
    const v = vim("|a").keys(":set ff=dos<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.option("ff")).toBe("unix");
    v.keys(":set bomb<CR>");
    expect(v.engine.message?.error).toBe(true);
    expect(v.option("bomb")).toBe(false);
  });

  it("'bomb' is what the page provides", () => {
    const store = new OptionStore(builtinRegistry());
    const b = new StringBuffer("x");
    store.provide("bomb", () => true);
    expect(store.get("bomb", b)).toBe(true);
  });

  it("[editor.options] cannot set them", () => {
    const store = new OptionStore(builtinRegistry());
    expect(store.startup({ ff: "dos" })).toHaveLength(1);
  });

  it("showtabline is 1 by default, set by name or stal, 0 to 2 only", () => {
    const v = vim("|a");
    expect(v.option("showtabline")).toBe(1);
    v.keys(":set stal=2<CR>");
    expect(v.option("showtabline")).toBe(2);
    v.keys(":set showtabline=0<CR>");
    expect(v.option("showtabline")).toBe(0);
    v.keys(":set stal=3<CR>");
    expect(v.engine.message?.text).toMatch(/^E474: /u);
    expect(v.option("showtabline")).toBe(0);
  });

  it("invisibles is on by default, a global boolean", () => {
    const v = vim("|a");
    expect(v.option("invisibles")).toBe(true);
    v.keys(":set noinvisibles<CR>");
    expect(v.option("invisibles")).toBe(false);
  });
});
