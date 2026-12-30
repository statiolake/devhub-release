import { describe, expect, it } from "vitest";
import { lastSearch, searchHistory } from "../search";
import { vimWithVimKeys as vim } from "../vimKeys.testKit";

describe("* # g* g#", () => {
  it("search the word under the cursor as a whole word", () => {
    vim("|foo bar foo").keys("*").is("foo bar |foo");
    vim("foo bar |foo").keys("#").is("|foo bar foo");
    vim("|foo foobar foo").keys("*").is("foo foobar |foo");
    vim("|foo x").keys("*").is("|foo x");
    vim("fo|o x foo").keys("*").is("foo x |foo");
  });

  it("g* g# match inside longer words", () => {
    vim("|foo foobar foo").keys("g*").is("foo |foobar foo");
    vim("foo foobar |foo").keys("g#").is("foo |foobar foo");
  });

  it("take a count, wrap, and a non-keyword is the run of non-blanks", () => {
    vim("|a x a x a").keys("2*").is("a x a x |a");
    vim("a x a x |a").keys("*").is("|a x a x a");
    vim("|-- ++ --").keys("*").is("-- ++ |--");
    vim("|  foo x foo").keys("*").is("  foo x |foo");
  });

  it("whole word ends where the script changes", () => {
    vim("|漢字ひらがな\nfoo 漢字カタカナ\n漢字")
      .keys("*")
      .is("漢字ひらがな\nfoo |漢字カタカナ\n漢字");
    vim("漢字ひ|らがな\nひらがなx").keys("*").is("漢字ひらがな\n|ひらがなx");
    vim("|漢字ひらがな\n漢字x").keys("*").is("漢字ひらがな\n|漢字x");
  });

  it("are the last search for n and N, and fail with E348 on a blank line", () => {
    const v = vim("|foo x foo y foo").keys("*n");
    v.is("foo x foo y |foo");
    expect(v.services?.state.get(lastSearch, v.buffer.id)?.backwards).toBe(
      false,
    );
    vim("|foo x foo y foo").keys("#n").is("foo x |foo y foo");
    const e = vim("|").keys("*");
    expect(e.engine.lastFailed).toBe(true);
    expect(e.engine.message?.code).toBe("E348");
    const h = vim("|foo x foo").keys("*");
    expect(h.services?.state.get(searchHistory, h.buffer.id)).toHaveLength(1);
  });

  it("the word searched for again by an empty pattern keeps its case", () => {
    const options = { "editor.ignore_case": true, "editor.smart_case": true };
    const text = "x\n|Foo\nfoo\nFoo";
    vim(text, { options }).keys("*2G//<CR>").is("x\nFoo\n|foo\nFoo");
    vim(text, { options }).keys("*:2<CR>://<CR>").is("x\nFoo\n|foo\nFoo");
    vim(text, { options }).keys("*:g//d<CR>").is("|x");
  });

  it("editor.ignore_case decides the case, editor.smart_case does not", () => {
    vim("|Foo foo Foo").keys("*").is("Foo foo |Foo");
    vim("|Foo foo Foo", {
      options: { "editor.ignore_case": true, "editor.smart_case": true },
    })
      .keys("*")
      .is("Foo |foo Foo");
    // nor for n and N after it, until a / search
    const options = { "editor.ignore_case": true, "editor.smart_case": true };
    vim("|Foo foo Foo", { options }).keys("*n").is("Foo foo |Foo");
    vim("|Foo foo Foo", { options }).keys("*N").is("|Foo foo Foo");
    vim("|Foo foo Foo", { options }).keys("/Foo<CR>n").is("|Foo foo Foo");
    vim("|Foo foo Foo\n|Foo foo Foo", { options })
      .keys("*n")
      .is("Foo foo ‖Foo\nFoo foo |Foo");
  });

  it('write the pattern to "/', () => {
    const v = vim("|foo bar").keys("*");
    expect(v.register("/")?.values[0][0]).toMatch(/foo/u);
    expect(v.register("/")?.values[0][0]).not.toBe("foo");
  });

  it("go to the next match of the primary's word, at each cursor", () => {
    vim("‖foo x |foo y foo")
      .keys("*")
      .is(
        "foo ‖x foo y |foo"
          .replace("‖x", "x")
          .replace("foo x foo", "foo x ‖foo"),
      );
    vim("a ‖foo b |bar foo bar").keys("*").is("a foo b bar ‖foo bar");
  });

  it("work with an operator, and delete to the numbered register", () => {
    vim("|foo bar foo").keys("d*").is("|foo");
    expect(vim("|foo bar foo").keys("d*").register("1")).toBeDefined();
  });
});

describe("gd gD", () => {
  it("gD goes to the first match, gd to the first of the function", () => {
    vim("int x;\n{\n  int y;\n  y = |x + y;\n}")
      .keys("gD")
      .is("int |x;\n{\n  int y;\n  y = x + y;\n}");
    vim("int y;\n\n{\n  int y;\n  x = |y;\n}")
      .keys("gd")
      .is("int y;\n\n{\n  int |y;\n  x = y;\n}");
    // The lines before the function end at a blank one, of blanks too.
    const v = vim("int x;\n  \nf()\n{\n |x;\n}").keys("gd");
    v.is("int x;\n  \nf()\n{\n |x;\n}");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("leave out comment lines, and fail on the declaration's own line", () => {
    vim("// foo\nfoo\nbar |foo").keys("gD").is("// foo\n|foo\nbar foo");
    const v = vim("foo |foo").keys("gD").is("foo |foo");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("fail on a non-keyword, and with N cursors use the primary's word", () => {
    const e = vim("|--").keys("gd");
    expect(e.engine.lastFailed).toBe(true);
    vim("int x;\nint y;\n|x + y\nx").keys("gD").is("int |x;\nint y;\nx + y\nx");
    vim("int x;\nint y;\n‖x + |y").keys("gD").is("int |x;\nint y;\nx + y");
  });
});
