import { describe, it } from "vitest";
import { vim } from "../vim.testKit";

describe("R", () => {
  it("overwrites, appending at the line end", () => {
    vim("|abcd").keys("Rxy<Esc>").is("x|ycd");
    vim("|ab").keys("Rxyz<Esc>").is("xy|z");
    vim("a|b\ncd").keys("Rxy<Esc>").is("ax|y\ncd");
  });

  it("<BS> puts the original back, and moves left before the start", () => {
    vim("|abcd").keys("Rxy<BS><BS>z<Esc>").is("|zbcd");
    vim("|ab").keys("Rxyz<BS><BS><BS><Esc>").is("|ab");
    vim("a|bcd").keys("Rx<BS><BS>y<Esc>").is("|ybcd");
    vim("|abcd").keys("Rx<BS><BS>y<Esc>").is("|ybcd");
  });

  it("a count types the replacement that many times, and . repeats it", () => {
    vim("|abcd").keys("2Rx<Esc>").is("x|xcd");
    vim("|abcd").keys("Rxy<Esc>l.").is("xyx|y");
    vim("|abcd").keys("Rxy<Esc>u").is("|abcd");
  });

  it("N cursors: each overwrites its own character, <BS> restores each", () => {
    vim("|ab\n|cd").keys("Rxy<Esc>").is("x|y\nx|y");
    vim("|abc\n|de").keys("Rxyz<BS><BS><Esc>").is("|xbc\n|xe");
    vim("|ab\ncd|").keys("Rx<Esc>.").is("‖xb\nc|x");
  });
});

describe("R with an IME commit", () => {
  it("overwrites as many characters as it has, appending past the line end", () => {
    vim("|abcd").keys("R").commit("あい").keys("<Esc>").is("あ|いcd");
    vim("a|b").keys("R").commit("日本語").keys("<Esc>").is("a日本|語");
  });

  it("<BS> puts back each character it overwrote", () => {
    vim("|abcd").keys("R").commit("あい").keys("<BS><Esc>").is("|あbcd");
    vim("|abcd").keys("R").commit("あい").keys("<BS><BS><Esc>").is("|abcd");
    vim("|ab").keys("R").commit("日本語").keys("<BS><BS><BS><Esc>").is("|ab");
  });

  it("is repeated by . and a count", () => {
    vim("|abcdef").keys("R").commit("あい").keys("<Esc>l.").is("あいあ|いef");
    vim("|abcdef").keys("2R").commit("あ").keys("<Esc>").is("あ|あcdef");
  });

  it("N cursors: each overwrites its own characters", () => {
    vim("|abc\n|de").keys("R").commit("あい").keys("<Esc>").is("あ|いc\nあ|い");
    vim("|abc\n|de")
      .keys("R")
      .commit("あい")
      .keys("<BS><Esc>")
      .is("|あbc\n|あe");
  });
});

describe("R then <CR>", () => {
  it("breaks the line without overwriting, and <BS> joins it again", () => {
    vim("a|bcd").keys("R<CR>x<Esc>").is("a\n|xcd");
    vim("a|bcd").keys("R<CR><BS><Esc>").is("|abcd");
    vim("a|bcd").keys("Rx<CR>y<BS><BS><BS><Esc>").is("|abcd");
  });

  it("N cursors: each joins its own line", () => {
    vim("a|bc\nd|ef").keys("R<CR><BS>x<Esc>").is("a|xc\nd|xf");
  });
});

describe("R then <Tab>", () => {
  const options = { "editor.insert_spaces": true, "editor.indent_width": 4 };
  it("overwrites one character with the tab", () => {
    vim("a|bcd", { options }).keys("R<Tab>x<Esc>").is("a   |xd");
  });
  it("<BS> puts the character back", () => {
    vim("a|bcd", { options }).keys("R<Tab><BS><Esc>").is("|abcd");
  });
});
