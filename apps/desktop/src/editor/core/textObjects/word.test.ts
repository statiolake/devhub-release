import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("iw and aw", () => {
  it("take a word, with the blanks after it for aw", () => {
    vim("foo b|ar baz").keys("diw").is("foo | baz");
    vim("foo b|ar baz").keys("daw").is("foo |baz");
  });

  it("aw takes the blanks before a word at the end of a line, but not an indent", () => {
    vim("foo b|ar").keys("daw").is("fo|o");
    vim("foo bar |baz").keys("daw").is("foo ba|r");
    expect(vim("  fo|o").keys("daw").buffer.getValue()).toBe("  ");
  });

  it("act on blanks as a unit", () => {
    vim("foo   |  bar").keys("diw").is("foo|bar");
    vim("foo   |  bar").keys("daw").is("fo|o");
  });

  it("take counts", () => {
    vim("foo b|ar baz qux").keys("d2iw").is("foo |baz qux");
    vim("foo b|ar baz qux").keys("d2aw").is("foo |qux");
    vim("foo b|ar baz qux").keys("2daw").is("foo |qux");
    vim("foo [b]ar baz qux").keys("2iwd").is("foo |baz qux");
  });

  it("go over line ends with a count", () => {
    vim("|foo\nbar baz").keys("d2iw").is("| baz");
    vim("|foo bar\n  baz qux").keys("d3aw").is("| qux");
  });

  it("fail where the count is more than the text has", () => {
    const v = vim("foo |bar").keys("d3iw");
    v.is("foo |bar");
    if (!v.engine.lastFailed) throw new Error("d3iw should fail");
  });

  it("end words where the script changes", () => {
    vim("漢字ひ|らがな カタカナ").keys("daw").is("漢字|カタカナ");
  });

  it("extend a visual selection by the next unit", () => {
    vim("[f]oo bar baz").keys("iwiwd").is("|bar baz");
    vim("[f]oo bar baz").keys("awawd").is("|baz");
    vim("[f]oo bar baz").keys("iwiwiwd").is("| baz");
  });

  it("extend a selection whose head is before its anchor backward", () => {
    // iw: to the start of the unit before the head, one unit at a time.
    vim("foo bar b[|az]").keys("iw").is("foo bar [|baz]");
    vim("foo bar [|ba]z").keys("iw").is("foo bar[| ba]z");
    vim("foo bar [|ba]z").keys("iwiw").is("foo [|bar ba]z");
    vim("foo bar [|ba]z").keys("3iw").is("foo[| bar ba]z");
    // aw: blanks with the word before them; a word with the blanks before it.
    vim("foo bar [|ba]z").keys("aw").is("foo [|bar ba]z");
    vim("foo bar[| b]az").keys("aw").is("foo[| bar b]az");
    vim("foo bar [|ba]z").keys("2aw").is("[|foo bar ba]z");
    // over a line end; and none left fails
    vim("foo\n[|ba]r").keys("iw").is("[|foo\nba]r");
    vim("[|fo]o bar").keys("iw").isMode("visual").is("[|fo]o bar");
    vim("b[|ar] b[|az]").keys("iw").is("[|bar] [|baz]");
  });

  it("work at every cursor", () => {
    vim("f|oo b|ar baz").keys("diw").is("| | baz");
    vim("f|oo x b|ar y").keys("daw").is("|x |y");
    vim("[f]oo [b]ar baz").keys("iwd").is("| | baz");
  });
});

describe("iW and aW", () => {
  it("take a WORD", () => {
    vim("foo.b|ar baz").keys("diW").is("| baz");
    vim("foo.b|ar baz").keys("daW").is("|baz");
    vim("foo.b|ar baz").keys("diw").is("foo.| baz");
  });

  it("take counts and extend a selection", () => {
    vim("a.b |c.d e.f").keys("d2aW").is("a.|b");
    vim("[a].b c.d e.f").keys("iWiWd").is("|c.d e.f");
  });

  it("work at every cursor", () => {
    vim("a|.b c.d e|.f").keys("diW").is("| c.d| ");
  });
});

describe("a charwise object in linewise visual mode", () => {
  it("makes the mode charwise, as Vim's", () => {
    vim("foo |bar baz").keys("Viw").isMode("visual").is("foo [ba|r] baz");
    vim("foo |bar baz").keys("Viwd").is("foo | baz");
    vim("foo |bar baz").keys("Viw<Esc>gvd").is("foo | baz");
  });

  it("N cursors: each selection becomes its word", () => {
    vim("|foo x\n|bar y").keys("Viwd").is("| x\n| y");
  });
});

describe("aw over empty lines", () => {
  it("takes them as blanks, with the word after them", () => {
    vim("ab\n|\ngh ij").keys("daw").is("ab\n| ij");
    vim("|ab\n\n\ngh ij").keys("d2aw").is("|gh ij");
    vim("|ab\n\ngh ij").keys("v2awd").is("| ij");
  });
});
