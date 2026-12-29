/**
 * The Editor's actions and aliases run by name from the command line
 * (`docs/editor.md` "Actions on the command line"): as their keys would in
 * the mode the line was opened in.
 */

import { coded } from "../../model/vimErrors";
import { describe, expect, it } from "vitest";
import { builtinRegistry } from "./builtins";
import { actionLine } from "./ex/parse";
import { vim } from "./vim.testKit";

describe("actionLine", () => {
  it("reads a name, the visual line start and a count's range", () => {
    expect(actionLine("action:foldOpen")).toEqual({
      kind: "action",
      id: "foldOpen",
    });
    expect(actionLine(" alias:deleteChar ")).toEqual({
      kind: "alias",
      id: "deleteChar",
    });
    expect(actionLine("'<,'>action:visualOtherEnd")).toEqual({
      kind: "action",
      id: "visualOtherEnd",
    });
    expect(actionLine(".,.+2alias:deleteChar")).toEqual({
      kind: "alias",
      id: "deleteChar",
      count: 3,
    });
  });

  it("refuses another range or an argument, and leaves other lines alone", () => {
    expect(actionLine("%action:foldOpen")).toEqual({
      error: coded("E481", "このコマンドには範囲を付けられません"),
    });
    expect(actionLine("action:foldOpen x")).toEqual({
      error: coded("E488", "余分な文字があります: x"),
    });
    expect(actionLine("s/a/action:x/")).toBeUndefined();
    expect(actionLine("set editor.tab_width=4")).toBeUndefined();
  });
});

describe("an action on the command line", () => {
  it("runs as its key in normal mode", () => {
    vim("|abc").keys(":alias:deleteChar<CR>").is("|bc");
    vim("|a\nb").keys(":action:join<CR>").is("a| b");
  });

  it("takes the count before the line", () => {
    vim("|abcd").keys("3:alias:deleteChar<CR>").is("|d");
  });

  it("waits for its characters as its key does", () => {
    vim("|abc").keys(":action:replaceChar<CR>x").is("|xbc");
  });

  it("is repeated by . as its key's change", () => {
    vim("|abcd").keys(":action:replaceChar<CR>xl.").is("x|xcd");
  });

  it("stops a recording, leaving its own line out of the macro", () => {
    vim("|abcd")
      .keys("qax:action:macroRecord<CR>")
      .is("|bcd")
      .keys("@a")
      .is("|cd");
  });

  it("begins an insert that . types again", () => {
    vim("|ab\ncd").keys(":action:appendAtEnd<CR>x<Esc>j.").is("abx\ncd|x");
  });

  it("runs in visual mode from a line opened there", () => {
    vim("|abc def")
      .keys("vll:action:visualOtherEnd<CR>")
      .isMode("visual")
      .keys("hd")
      .is("| def");
  });

  it("refuses an action of another mode, saying which", () => {
    const v = vim("|abc").keys(":action:visualOtherEnd<CR>");
    v.is("|abc");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("refuses an action that is not", () => {
    const v = vim("|abc").keys(":action:noSuchThing<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe("the registry", () => {
  it("titles every action and alias, in Japanese and English", () => {
    const registry = builtinRegistry("mac");
    const untitled = [...registry.actions(), ...registry.aliases()].filter(
      (one) => one.title.trim() === "" || one.english.trim() === "",
    );
    expect(untitled.map((one) => one.id)).toEqual([]);
  });
});
