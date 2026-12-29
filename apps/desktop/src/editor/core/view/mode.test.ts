/**
 * The engine's read-only view mode: each kept command in a view, a
 * changing key's E21, an action on a free key and an override, a visual
 * range handed over, one cursor.
 */

import { errorMessage } from "../engineCore";
import { vimError } from "../../../model/vimErrors";
import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../builtins";
import { viewVim } from "../viewVim.testKit";
import { checkViewActions, type ViewAction } from "./mode";

const E21 = errorMessage(vimError.notModifiable());
const TEXT = "|one two\nthree four\nfive six\nseven\neight";

/** Review's keys in the file (`extensions.md`, "A view's keys: the view mode"). */
const REVIEW: readonly ViewAction[] = [
  { name: "comment", key: "c" },
  { name: "submit", key: "S" },
  { name: "scope", key: "s" },
  { name: "toView", key: "u" },
  { name: "clear", key: "X" },
  { name: "reread", key: "r" },
  { name: "viewedNext", key: "x" },
  { name: "nextChange", key: "]c" },
  { name: "previousChange", key: "[c" },
  { name: "nextFile", key: "]f" },
  { name: "previousFile", key: "[f" },
  { name: "open", key: "e", overrides: ["e"] },
  { name: "question", key: "?", overrides: ["?"] },
  { name: "viewed", key: "<Space>", overrides: ["<Space>"] },
];

describe("the view mode's kept commands", () => {
  it.each([
    [
      "a motion with a count",
      "2w",
      "one two\n|three four\nfive six\nseven\neight",
    ],
    ["j and $", "j$", "one two\nthree fou|r\nfive six\nseven\neight"],
    ["G", "G", "one two\nthree four\nfive six\nseven\n|eight"],
    ["{n}G", "3G", "one two\nthree four\n|five six\nseven\neight"],
    ["gg", "Ggg", TEXT],
    ["/ and n", "/e<CR>n", "one two\nthr|ee four\nfive six\nseven\neight"],
    ["? and n", "G?o<CR>n", "one tw|o\nthree four\nfive six\nseven\neight"],
    ["a mark", "jmaG'a", "one two\n|three four\nfive six\nseven\neight"],
    ["the jump list", "G<C-o>", TEXT],
    [
      "<C-o> then <C-i>",
      "G<C-o><C-i>",
      "one two\nthree four\nfive six\nseven\n|eight",
    ],
  ])("%s", (_, keys, after) => {
    const v = viewVim(TEXT).keys(keys).is(after);
    expect(v.engine.message?.error ?? false).toBe(false);
  });

  it("* and #", () => {
    viewVim("|ab x\nab\ncd ab")
      .keys("*")
      .is("ab x\n|ab\ncd ab")
      .keys("#")
      .is("|ab x\nab\ncd ab");
  });

  it("scrolls", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${String(i)}`);
    const v = viewVim(`|${text.join("\n")}`, { view: { height: 10 } }).keys(
      "<C-d>",
    );
    expect(v.cursors.cursors[0].head.lineNumber).toBeGreaterThan(1);
    v.keys("zt<C-u>zz<C-f><C-b><C-e><C-y>zb");
    expect(v.engine.message?.error ?? false).toBe(false);
  });

  it("yanks a visual selection into the register and the clipboard", () => {
    const v = viewVim(TEXT).keys("vey");
    expect(v.mode).toBe("normal");
    expect(v.register('"')?.values).toEqual([["one"]]);
    expect(v.clipboard).toBe("one");
    v.keys("Vjy");
    expect(v.register('"')?.type).toBe("line");
    v.keys("<C-v>jy<Esc>");
    expect(v.mode).toBe("normal");
  });

  it("gives the Editor's copy to the page, on its keys for the platform", () => {
    const v = viewVim(TEXT).keys("<D-c>");
    expect(v.copies).toBe(1);
    v.keys("v<Copy>").isMode("visual");
    expect(v.copies).toBe(2);
  });

  it("keeps one cursor: the multi-cursor keys are not bound", () => {
    const v = viewVim(TEXT).keys("gb");
    expect(v.cursors.cursors).toHaveLength(1);
    v.keys("<D-d><D-M-Down>");
    expect(v.cursors.cursors).toHaveLength(1);
  });
});

describe("a changing key", () => {
  it.each([
    "x",
    "dd",
    "cw",
    "rx",
    "s",
    "S",
    "C",
    "D",
    "p",
    "u",
    "<C-r>",
    ".",
    "i",
    "a",
    "o",
    "J",
    "~",
    ">>",
    "gUiw",
    "<C-a>",
    "R",
  ])("%s says E21 and changes nothing", (keys) => {
    const v = viewVim(TEXT).keys(keys);
    expect(v.engine.message).toEqual(E21);
    expect(v.mode).toBe("normal");
    expect(v.buffer.getValue()).toBe(TEXT.replace("|", ""));
  });

  it("rx takes its character: x is not typed after", () => {
    const v = viewVim(TEXT).keys("rx");
    expect(v.engine.pending).toBe(false);
    v.is(TEXT);
  });

  it("in visual mode, d and u say E21 and the visual mode ends", () => {
    for (const keys of ["vld", "vlu", "Vx"]) {
      const v = viewVim(TEXT).keys(keys);
      expect(v.engine.message).toEqual(E21);
      expect(v.mode).toBe("normal");
    }
  });

  it("the commands that change nothing and have no place here only beep", () => {
    for (const keys of [":", "zc", "<C-w>v", "q", "K"]) {
      const v = viewVim(TEXT).keys(keys);
      expect(v.engine.message?.text ?? "").not.toBe(vimError.notModifiable());
    }
  });
});

describe("a page's actions", () => {
  it("binds a free key and hands over the cursor", () => {
    const v = viewVim(TEXT, { actions: [{ name: "comment", key: "c" }] }).keys(
      "jwc",
    );
    expect(v.taken).toEqual([
      { name: "comment", selection: { cursor: { lineNumber: 2, column: 7 } } },
    ]);
    // `cs` (change surround) went with `c`, and `cw` is the action then `w`.
    expect(v.engine.message).toBeUndefined();
  });

  it("hands over a visual range, start before end, and ends the visual mode", () => {
    const v = viewVim(TEXT, { actions: [{ name: "comment", key: "c" }] }).keys(
      "jjvkc",
    );
    expect(v.mode).toBe("normal");
    expect(v.taken[0].selection).toEqual({
      cursor: { lineNumber: 2, column: 1 },
      range: {
        start: { lineNumber: 2, column: 1 },
        end: { lineNumber: 3, column: 1 },
      },
    });
    v.keys("Vjc");
    expect(v.taken[1].selection.range).toEqual({
      start: { lineNumber: 2, column: 1 },
      end: { lineNumber: 3, column: 8 },
    });
  });

  it("refuses a view key without an override, and an override of no key", () => {
    const check = checkViewActions(builtinRegistry("mac"), [
      { name: "open", key: "e" },
      { name: "near", key: "ge" },
      { name: "bad", key: "Z", overrides: ["Z"] },
      { name: "help", key: "g?" },
      { name: "tab", key: "<Tab>" },
      { name: "first", key: "]c" },
      { name: "twice", key: "]c" },
      { name: "loose", key: "<space>", overrides: ["<Space>"] },
    ]);
    expect(check.bound.map((a) => a.name)).toEqual(["first", "loose"]);
    expect(check.refused.map((r) => r.action.name)).toEqual([
      "open",
      "near",
      "bad",
      "help",
      "tab",
      "twice",
    ]);
    expect(check.bound.at(-1)).toMatchObject({ name: "loose", key: "<Space>" });
  });

  it("takes decision 12's map whole, and Vim's keys around it still work", () => {
    const check = checkViewActions(builtinRegistry("mac"), REVIEW);
    expect(check.refused).toEqual([]);
    const v = viewVim(TEXT, { actions: REVIEW });
    for (const action of REVIEW) {
      v.keys(action.key);
      expect(v.taken.at(-1)?.name).toBe(action.name);
    }
    expect(v.taken).toHaveLength(REVIEW.length);
    // `ge` `E` `/` `N` `l` `v` remain.
    v.keys("ggwge").is(TEXT.replace("|one", "on|e"));
    v.keys("E").is("one tw|o\nthree four\nfive six\nseven\neight");
    v.keys("gg/f<CR>N");
    expect(v.cursors.cursors[0].head.lineNumber).toBe(3);
    v.keys("0l").is("one two\nthree four\nf|ive six\nseven\neight");
    v.keys("v").isMode("visual");
  });

  it("g? asks for the page's list of keys", () => {
    const v = viewVim(TEXT).keys("g?");
    expect(v.helps).toBe(1);
    expect(v.engine.message).toBeUndefined();
  });
});
