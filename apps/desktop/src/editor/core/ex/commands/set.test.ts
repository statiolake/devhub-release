/**
 * `:set` over every option: the forms, the errors, the model's indent
 * options, `|`, N cursors. Ported from devhubVim's `:set` cases
 * (`vimEngine.test.ts`, `vimCmdline.test.ts`).
 */

import { describe, expect, it } from "vitest";
import { vim } from "../../testing/vim";

const said = (v: ReturnType<typeof vim>) => v.engine.message?.text;

describe(":set forms", () => {
  it("booleans: on, no, inv, !, ?, &", () => {
    const v = vim("|a");
    v.keys(":set ic?<CR>");
    expect(said(v)).toBe("noignorecase");
    v.keys(":se ic<CR>:set ic?<CR>");
    expect(said(v)).toBe("ignorecase");
    v.keys(":set noic<CR>");
    expect(v.option("ignorecase")).toBe(false);
    v.keys(":set invic<CR>");
    expect(v.option("ignorecase")).toBe(true);
    v.keys(":set ic!<CR>");
    expect(v.option("ignorecase")).toBe(false);
    v.keys(":set ws&<CR>:set nows<CR>:set wrapscan&<CR>");
    expect(v.option("wrapscan")).toBe(true);
  });

  it("numbers and strings: =, :, += -= ^=, and a value shown", () => {
    const v = vim("|a");
    v.keys(":set noic tw=20<CR>:set tw?<CR>");
    expect(said(v)).toBe("textwidth=20");
    v.keys(":set tw:30<CR>:set tw<CR>");
    expect(said(v)).toBe("textwidth=30");
    v.keys(":set tw+=5<CR>");
    expect(v.option("textwidth")).toBe(35);
    v.keys(":set tw-=10<CR>");
    expect(v.option("textwidth")).toBe(25);
    v.keys(":set tw^=2<CR>");
    expect(v.option("textwidth")).toBe(50);
    v.keys(":set tw&<CR>");
    expect(v.option("textwidth")).toBe(0);
  });

  it("comma lists: += adds once, ^= prepends, -= removes an item", () => {
    const v = vim("|a");
    v.keys(":set nf+=alpha<CR>");
    expect(v.option("nrformats")).toBe("bin,hex,alpha");
    v.keys(":set nf+=hex<CR>");
    expect(v.option("nrformats")).toBe("bin,hex,alpha");
    v.keys(":set nf-=hex<CR>");
    expect(v.option("nrformats")).toBe("bin,alpha");
    v.keys(":set nf^=hex<CR>");
    expect(v.option("nrformats")).toBe("hex,bin,alpha");
    v.keys(":set nrformats=<CR>");
    expect(v.option("nrformats")).toBe("");
  });

  it("names and short names, several to a line, `|` after it", () => {
    const v = vim("|a\nb\nc");
    v.keys(":set ic scs ts=2|set tw=7<CR>");
    expect(v.option("ignorecase")).toBe(true);
    expect(v.option("smartcase")).toBe(true);
    expect(v.option("tabstop")).toBe(2);
    expect(v.option("textwidth")).toBe(7);
  });

  it("a backslash keeps a blank or a backslash in a string value", () => {
    const v = vim("|a");
    v.keys(":set qe=a\\ b<CR>");
    expect(v.option("quoteescape")).toBe("a b");
    v.keys(":set qe=\\\\<CR>");
    expect(v.option("quoteescape")).toBe("\\");
  });

  it("a query of several options joins them", () => {
    const v = vim("|a");
    v.keys(":set sw? ts et?<CR>");
    expect(said(v)).toBe("shiftwidth=4  tabstop=4  expandtab");
  });

  it(":set lists what is not default; :set all lists all; :set all& resets", () => {
    const v = vim("|a");
    v.keys(":set<CR>");
    expect(said(v)).toBe("--- Options ---");
    v.keys(":set ic tw=3<CR>:set<CR>");
    expect(said(v)).toBe("--- Options ---\n  ignorecase\n  textwidth=3");
    v.keys(":set all<CR>");
    expect(said(v)).toContain("\n  incsearch");
    expect(said(v)).toContain("  textwidth=3");
    v.keys(":set<CR>");
    expect(v.engine.message?.table?.rows).toEqual([
      { cells: ["ignorecase", "on", { text: "set", dim: true }] },
      {
        cells: [
          "textwidth",
          { text: "3", mono: false },
          { text: "set", dim: true },
        ],
      },
    ]);
    v.keys(":set ts?<CR>");
    expect(v.engine.message?.table).toBeUndefined();
    v.keys(":set all&<CR>");
    expect(v.option("ignorecase")).toBe(false);
    expect(v.option("textwidth")).toBe(0);
  });
});

describe(":set errors", () => {
  it("E518 for an unknown option; the arguments before it applied", () => {
    const v = vim("|a");
    v.keys(":set ic nonsense tw=9<CR>");
    expect(said(v)).toBe("E518: Unknown option: nonsense");
    expect(v.option("ignorecase")).toBe(true);
    expect(v.option("textwidth")).toBe(0);
  });

  it("E474 for a boolean given a value, no/inv of a non-boolean, and a refused value", () => {
    const v = vim("|a");
    v.keys(":set ic=1<CR>");
    expect(said(v)).toBe("E474: Invalid argument: ic=1");
    v.keys(":set notw<CR>");
    expect(said(v)).toBe("E474: Invalid argument: notw");
    v.keys(":set tw!<CR>");
    expect(said(v)).toBe("E474: Invalid argument: tw!");
    v.keys(":set nf=foo<CR>");
    expect(said(v)).toBe("E474: Invalid argument: nrformats=foo");
    expect(v.option("nrformats")).toBe("bin,hex");
  });

  it("E521 for a number that is none, E487 for one refused", () => {
    const v = vim("|a");
    v.keys(":set ts=x<CR>");
    expect(said(v)).toBe("E521: Number required after =: ts=x");
    v.keys(":set ts=0<CR>");
    expect(said(v)).toBe("E487: Argument must be positive");
    expect(v.option("tabstop")).toBe(4);
  });

  it("a failing :set fails the line: a `|` after it does not run", () => {
    const v = vim("|a\nb");
    v.keys(":set nonsense|set ic<CR>");
    expect(v.option("ignorecase")).toBe(false);
  });
});

describe(":set indentation", () => {
  it("ts= sw= et set the buffer's indentation; >> follows", () => {
    const v = vim("|a");
    v.keys(":set ts=2 sw=3 et<CR>");
    expect(v.buffer.getOptions()).toEqual({
      tabSize: 2,
      indentSize: 3,
      insertSpaces: true,
    });
    v.keys(">>");
    expect(v.buffer.getValue()).toBe("   a");
    v.keys(":set noet<CR>:set et?<CR>");
    expect(said(v)).toBe("noexpandtab");
    v.keys(":set et=1<CR>");
    expect(said(v)).toContain("E474");
    v.keys(":set ts& et!<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(4);
    expect(v.buffer.getOptions().insertSpaces).toBe(true);
  });
});

describe(":set with N cursors", () => {
  it("sets the option once and leaves every cursor where it was", () => {
    const v = vim("|a\n|b\n|c");
    v.keys(":set ic tw=5<CR>");
    expect(v.option("ignorecase")).toBe(true);
    expect(v.option("textwidth")).toBe(5);
    v.is("|a\n|b\n|c");
    v.keys(":set tw?<CR>");
    expect(said(v)).toBe("textwidth=5");
  });
});

describe("[editor.options] at startup (OptionStore.startup)", () => {
  it("sets global and buffer options, applies the indent ones to a buffer, says what it refuses", () => {
    const v = vim("|a");
    const store = v.services!.options;
    const refused = store.startup({
      ts: 2,
      ignorecase: true,
      textwidth: 30,
      nonsense: 1,
      wrapscan: "yes",
      shiftwidth: 0,
    });
    expect(refused).toEqual([
      "E518: Unknown option: nonsense",
      "E474: Invalid argument: wrapscan=yes (a boolean option)",
      "E487: Argument must be positive",
    ]);
    expect(v.option("ignorecase")).toBe(true);
    // A buffer option is what a buffer starts with.
    expect(v.option("textwidth")).toBe(30);
    store.applyStartup(v.buffer);
    expect(v.option("tabstop")).toBe(2);
    // `:set` over it, and `&` back to the option's own default.
    v.keys(":set tw=5<CR>:set tw&<CR>");
    expect(v.option("textwidth")).toBe(0);
  });
});
