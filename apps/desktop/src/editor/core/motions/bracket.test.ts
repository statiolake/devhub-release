/** `%` across lines and with quotes, `{N}%`, `[( [{ ]) ]}`. */

import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

describe("%", () => {
  it("matches brackets across lines, both ways", () => {
    vim("|if (a) {\n  x;\n}").keys("%").is("if (a|) {\n  x;\n}");
    vim("if (a) |{\n  x;\n}").keys("%").is("if (a) {\n  x;\n|}");
    vim("if (a) {\n  x;\n|}").keys("%").is("if (a) |{\n  x;\n}");
    vim("|foo(a,\n  b)\nx").keys("%").is("foo(a,\n  b|)\nx");
    vim("foo(a,\n  b|)\nx").keys("%").is("foo|(a,\n  b)\nx");
    vim("|{ \\[a\\] (b) }").keys("%").is("{ \\[a\\] (b) |}");
  });

  it("finds the first bracket after the cursor on the line", () => {
    vim("|ab (c d)").keys("%").is("ab (c d|)");
    vim("a(b) |c").keys("%").is("a(b) |c");
  });

  it("nests, and fails where nothing matches", () => {
    vim("|((a)(b))").keys("%").is("((a)(b)|)");
    const v = vim("|(a").keys("%");
    v.is("|(a");
    expect(v.engine.lastFailed).toBe(true);
    const w = vim("|abc").keys("%");
    expect(w.engine.lastFailed).toBe(true);
  });

  it("skips quoted brackets, unless it starts in the quotes", () => {
    vim('|f(")", x)').keys("%").is('f(")", x|)');
    vim("|f(')', x)").keys("%").is("f(')', x|)");
    vim('f(|"(x)")').keys("%").is('f("(x|)")');
  });

  it("is inclusive: d% deletes both brackets", () => {
    vim("a |(b\nc) d").keys("d%").is("a | d");
  });

  it("works at every cursor", () => {
    vim("|(a) |{b} |(c)").keys("%").is("(a|) {b|} (c|)");
  });
});

describe("{N}%", () => {
  it("goes to the line N percent into the file, keeping the column or, with editor.start_of_line, at its first non-blank", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `  l${String(i + 1)}`);
    const at = (line: number) =>
      lines.map((l, i) => (i === line - 1 ? `|${l}` : l)).join("\n");
    const text = lines.join("\n");
    vim(`|${text}`).keys("50%").is(at(5));
    vim(`|${text}`).keys("1%").is(at(1));
    vim(`|${text}`).keys("11%").is(at(2));
    vim(`|${text}`).keys("100%").is(at(10));
    vim("|a\n  b", { options: { "editor.start_of_line": true } })
      .keys("100%")
      .is("a\n  |b");
  });

  it("fails over 100, and is linewise after an operator", () => {
    expect(vim("a\n|b").keys("101%").engine.lastFailed).toBe(true);
    vim("|a\nb\nc\nd").keys("d50%").is("|c\nd");
  });

  it("collapses the cursors to one", () => {
    vim("|a\nb\n|c\nd").keys("50%").is("a\n|b\nc\nd");
  });
});

describe("[( [{ ]) ]}", () => {
  it("go to the unmatched bracket around the cursor", () => {
    vim("f(a, (b), |c)").keys("[(").is("f|(a, (b), c)");
    vim("f(a, |c, (b))").keys("])").is("f(a, c, (b)|)");
    vim("{ x(a|b) y }").keys("[{").is("|{ x(ab) y }");
    vim("{ x(a|b) y }").keys("]}").is("{ x(ab) y |}");
  });

  it("count the unmatched brackets, and stop at the outermost", () => {
    vim("((a|))").keys("2[(").is("|((a))");
    vim("((a|))").keys("5[(").is("|((a))");
  });

  it("fail where there is none", () => {
    const v = vim("a|b").keys("[(");
    v.is("a|b");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("skip quoted and escaped brackets", () => {
    vim('f(")" |x)').keys("])").is('f(")" x|)');
    vim("f(a \\\\) |x)").keys("])").is("f(a \\\\) x|)");
  });

  it("leave a string for the block it is in", () => {
    vim('{\n  x("a |b");\n}').keys("[{").is('|{\n  x("a b");\n}');
    vim('{\n  x("a |b");\n}').keys("]}").is('{\n  x("a b");\n|}');
    vim('{\n  x("a |b");\n}').keys("[(").is('{\n  x|("a b");\n}');
  });

  it("are exclusive: d]) leaves the bracket, and work at every cursor", () => {
    vim("(a|b c)").keys("d])").is("(a|)");
    vim("(a|b) (c|d)").keys("[(").is("|(ab) |(cd)");
  });
});
