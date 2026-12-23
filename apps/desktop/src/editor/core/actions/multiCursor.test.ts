/**
 * Making cursors: `gb` `gB` `<D-d>` `<D-S-l>` `<D-M-Down>` `<D-M-Up>` and
 * the `<Esc>` that takes them back (the engine's). A command that fails
 * leaves the cursors as they were.
 */

import { describe, it } from "vitest";
import { vim } from "../vim.testKit";

describe("gb", () => {
  it("adds a cursor at the next match of the word, as a whole word", () => {
    vim("|foo foobar foo").keys("gb").is("|foo foobar ‖foo");
  });

  it("keeps the offset within the word", () => {
    vim("f|oo x foo").keys("gb").is("f|oo x f‖oo");
  });

  it("repeats to add more, and goes around the buffer", () => {
    vim("|foo\nfoo\nfoo").keys("gbgb").is("|foo\n|foo\n‖foo");
    vim("foo\n|foo\nfoo").keys("gb").is("foo\n|foo\n‖foo");
    vim("foo\nfoo\n|foo").keys("gb").is("‖foo\nfoo\n|foo");
  });

  it("skips matches that hold a cursor, and fails when none is left", () => {
    vim("|foo foo").keys("gbgb").is("|foo ‖foo");
  });

  it("fails with no other match", () => {
    vim("|foo bar").keys("gb").is("|foo bar");
  });

  it("takes a count", () => {
    vim("|a a a a").keys("2gb").is("|a |a ‖a a");
  });

  it("works from a word after the cursor, and on a non-word run", () => {
    vim("| foo foo").keys("gb").is("| foo ‖foo");
    vim("|++ ++").keys("gb").is("|++ ‖++");
  });

  it("<D-d> is gb", () => {
    vim("|foo foo").keys("<D-d>").is("|foo ‖foo");
  });

  it("an edit goes to every cursor, and <Esc> takes them back", () => {
    vim("|foo foo foo").keys("gbgbx").is("|oo |oo ‖oo");
    vim("|foo foo").keys("gb<Esc>").is("foo |foo");
  });
});

describe("gb in visual mode", () => {
  it("looks for the selected text as typed", () => {
    vim("[f|o]o foobar").keys("gb").is("[f|o]o [f‖o]obar");
  });

  it("fails over several lines", () => {
    vim("[|foo\nfo]o").keys("gb").is("[|foo\nfo]o");
  });
});

describe("gB", () => {
  it("adds a cursor at every match", () => {
    vim("|foo foobar foo foo").keys("gB").is("‖foo foobar |foo |foo");
  });

  it("keeps the primary, and cursors already there", () => {
    vim("foo ‖foo |foo").keys("gB").is("|foo ‖foo |foo");
  });

  it("<D-S-l> is gB", () => {
    vim("|a a").keys("<D-S-l>").is("|a |a");
  });
});

describe("<D-M-Down> <D-M-Up>", () => {
  it("adds a cursor on the line below, at the same column", () => {
    vim("a|bc\nabc\nabc").keys("<D-M-Down>").is("a|bc\na‖bc\nabc");
    vim("a|bc\nabc\nabc").keys("<D-M-Down><D-M-Down>").is("a|bc\na|bc\na‖bc");
  });

  it("adds above the highest", () => {
    vim("abc\nabc\na|bc").keys("<D-M-Up><D-M-Up>").is("a‖bc\na|bc\na|bc");
  });

  it("keeps the wanted column across a short line", () => {
    vim("abc|d\nx\nabcd").keys("<D-M-Down><D-M-Down>").is("abc|d\n|x\nabc‖d");
  });

  it("takes a count, and fails with no line to add", () => {
    vim("|a\na\na").keys("2<D-M-Down>").is("|a\n|a\n‖a");
    vim("a\n|a").keys("<D-M-Down>").is("a\n|a");
  });
});

describe("the chords by platform", () => {
  it("Windows and Linux: Control-Shift-L is gB; Control-D stays Vim's", () => {
    for (const platform of ["windows", "linux"] as const) {
      vim("|a a", { platform }).keys("<C-S-l>").is("|a |a");
      vim("|a a", { platform }).keys("<D-d>").is("|a a");
    }
  });

  it("a line below: Control-Alt on Windows, Alt-Shift on Linux", () => {
    vim("a|bc\nabc", { platform: "windows" })
      .keys("<C-M-Down>")
      .is("a|bc\na‖bc");
    vim("a|bc\nabc", { platform: "linux" }).keys("<M-S-Down>").is("a|bc\na‖bc");
    vim("abc\na|bc", { platform: "linux" }).keys("<M-S-Up>").is("a‖bc\na|bc");
    vim("a|bc\nabc", { platform: "linux" }).keys("<D-M-Down>").is("a|bc\nabc");
  });
});
