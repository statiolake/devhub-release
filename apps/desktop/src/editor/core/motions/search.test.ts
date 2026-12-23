/**
 * `/ ? n N`, offsets, the JavaScript patterns, `E383`, 'ignorecase' and
 * 'smartcase', 'wrapscan' and the history, with N cursors too. The command
 * line is the harness's (`vim.testKit.ts` types `/…<CR>`).
 */

import { describe, expect, it } from "vitest";
import {
  lastSearch,
  patternMatchCase,
  regexError,
  searchHistory,
} from "../search";
import { pushHistory } from "../../../model/lineHistory";
import { vim } from "../vim.testKit";

describe("/ ? n N", () => {
  it("searches forward and backward, n and N repeat", () => {
    vim("|foo bar foo bar").keys("/bar<CR>").is("foo |bar foo bar");
    vim("|foo bar foo bar").keys("/bar<CR>n").is("foo bar foo |bar");
    vim("|foo bar foo bar").keys("/bar<CR>nN").is("foo |bar foo bar");
    vim("foo bar foo |bar").keys("?foo<CR>").is("foo bar |foo bar");
    vim("foo bar foo bar|").keys("?bar<CR>").is("foo bar foo |bar");
    vim("foo bar foo bar|").keys("?bar<CR>n").is("foo |bar foo bar");
    vim("a| a a").keys("?a<CR>N").is("a |a a");
  });

  it("takes a count, going round the buffer with 'wrapscan'", () => {
    vim("|a x a x a x a").keys("/a<CR>2n").is("a x a x a x |a");
    vim("|a x a x a").keys("/a<CR>2n").is("|a x a x a");
    vim("|a x a x a x a").keys("3/a<CR>").is("a x a x a x |a");
  });

  it("goes over lines, and a single match is found again", () => {
    vim("|x\nfoo\ny").keys("/foo<CR>").is("x\n|foo\ny");
    vim("x\nfo|o\ny").keys("/foo<CR>").is("x\n|foo\ny");
    vim("x\nfoo\ny|").keys("/foo<CR>").is("x\n|foo\ny");
  });

  it("an empty pattern is the last one", () => {
    vim("|a b a b a").keys("/b<CR>//<CR>").is("a b a |b a");
    vim("|a b a b a").keys("/b<CR>/<CR>").is("a b a |b a");
    vim("a b a |b a").keys("?a<CR>//<CR>").is("a b a b |a");
  });

  it("n goes the way the last search did", () => {
    vim("a b a |b a").keys("?a<CR>n").is("|a b a b a");
    vim("a b a |b a").keys("?a<CR>N").is("a b a b |a");
  });

  it("fails with E35 with no last pattern, and E486 with no match", () => {
    const none = vim("|abc").keys("n");
    expect(none.engine.lastFailed).toBe(true);
    expect(none.engine.message?.text).toMatch(/^E35/u);
    const slash = vim("|abc").keys("//<CR>");
    expect(slash.engine.message?.text).toMatch(/^E35/u);
    const missing = vim("|abc").keys("/x<CR>").is("|abc");
    expect(missing.engine.lastFailed).toBe(true);
    expect(missing.engine.message).toEqual({
      text: "E486: 見つかりません: x",
      error: true,
    });
  });

  it("works from a visual selection, as a motion", () => {
    vim("a[b]c foo").keys("/foo<CR>").is("a[bc |f]oo");
  });

  it("is an operator's motion: exclusive, with the line typed after d", () => {
    vim("|a foo b").keys("d/foo<CR>").is("|foo b");
    vim("a foo |b").keys("d?foo<CR>").is("a |b");
    vim("|a foo b").keys("d/foo/e<CR>").is("| b");
    vim("|a\nfoo\ny").keys("d/foo/+0<CR>").is("|y");
    expect(vim("|abc").keys("d/x<CR>").is("|abc").engine.lastFailed).toBe(true);
  });

  it("every cursor goes to its own next match", () => {
    vim("|a b a|a b").keys("/b<CR>").is("a |b aa |b");
  });

  it("with N cursors, a cursor that wraps goes round on its own", () => {
    vim("a|b a|b").keys("/b<CR>").is("a|b a‖b");
    vim("|ab a|b ab").keys("/a<CR>").is("ab ‖ab |ab");
  });

  it("counts for every cursor", () => {
    vim("|x a a |x a a").keys("2/a<CR>").is("x a |a x a |a");
  });
});

describe("search offsets", () => {
  it("e: the end of the match, inclusive", () => {
    vim("|x foo y").keys("/foo/e<CR>").is("x fo|o y");
    vim("|x foo y").keys("/foo/e+1<CR>").is("x foo| y");
    vim("|x foo y").keys("/foo/e-1<CR>").is("x f|oo y");
  });

  it("s and b: from the start of the match", () => {
    vim("|x foo y").keys("/foo/s+1<CR>").is("x f|oo y");
    vim("|x foo y").keys("/foo/b-1<CR>").is("x| foo y");
    vim("|x foo y").keys("/foo/s<CR>").is("x |foo y");
  });

  it("the match the cursor is on is one when the offset is past it", () => {
    vim("|foo foo").keys("/foo/e<CR>").is("fo|o foo");
    vim("|foo foo").keys("/foo/e<CR>n").is("foo fo|o");
    vim("|foo foo").keys("2/foo/e<CR>").is("foo fo|o");
    vim("|foo foo").keys("d/foo/e<CR>").is("| foo");
    vim("|foo foo").keys("/foo/s+1<CR>").is("f|oo foo");
    vim("|foo\nx foo\ny").keys("/foo/+1<CR>").is("foo\nx foo\n|y");
  });

  it("a line offset is linewise, to the first non-blank", () => {
    vim("|x\nfoo\n  y").keys("/foo/+1<CR>").is("x\nfoo\n  |y");
    vim("x\nfoo\n  |y").keys("?foo?-1<CR>").is("|x\nfoo\n  y");
    vim("|x\nfoo\n  y").keys("/foo/+9<CR>").is("x\nfoo\n  |y");
  });

  it("n repeats the offset and does not stay on the same match", () => {
    vim("|a foo foo").keys("/foo/e<CR>n").is("a foo fo|o");
    vim("|a foo foo").keys("/foo/s-1<CR>n").is("a foo| foo");
    vim("|a foo foo").keys("/foo/e<CR>nN").is("a fo|o foo");
    vim("a foo fo|o").keys("?foo?e<CR>").is("a fo|o foo");
  });

  it("// drops the offset, an empty line keeps it", () => {
    vim("|a foo foo").keys("/foo/e<CR>//<CR>").is("a foo |foo");
    vim("|a foo foo").keys("/foo/e<CR>/<CR>").is("a foo fo|o");
    vim("|a foo foo").keys("/foo/e<CR>//e<CR>").is("a foo fo|o");
  });

  it("an e offset is the last character of a multi-line match", () => {
    vim("|a b\nc d").keys("/b\\nc/e<CR>").is("a b\n|c d");
  });

  it("a bad offset is an error", () => {
    const v = vim("|a foo").keys("/foo/x<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.text).toMatch(/^E474/u);
  });

  it("works at every cursor", () => {
    vim("|a foo\n|b foo").keys("/foo/e<CR>").is("a fo|o\nb fo|o");
  });
});

describe("patterns are JavaScript regular expressions", () => {
  it("matches as VS Code's find does", () => {
    vim("|x foobar foo").keys("/\\bfoo\\b<CR>").is("x foobar |foo");
    vim("|ab aab").keys("/a{2}<CR>").is("ab |aab");
    vim("|cat dog").keys("/(dog|cat)s?<CR>").is("cat |dog");
    vim("|a1 b22").keys("/\\d+<CR>n").is("a1 b|22");
    vim("|foo=bar").keys("/(?<==)bar<CR>").is("foo=|bar");
    vim("|x foo(1)").keys("/foo\\(<CR>").is("x |foo(1)");
    vim("|x a+b").keys("/a\\+<CR>").is("x |a+b");
    vim("|a/b a").keys("/\\/b<CR>").is("a|/b a");
  });

  it("\\n matches the line break", () => {
    vim("|ab\nc\nb\nd").keys("/b\\nd<CR>").is("ab\nc\n|b\nd");
    vim("|ab\nc\nb\nd").keys("/b\\nd<CR>N").is("ab\nc\n|b\nd");
  });

  it("^ and $ match at every line", () => {
    vim("|ab\ncd").keys("/^c<CR>").is("ab\n|cd");
    vim("|ab\ncd").keys("/b$<CR>").is("a|b\ncd");
  });

  it("an empty match is found without stalling", () => {
    vim("|ab\ncd").keys("/^<CR>").is("ab\n|cd");
    vim("|ab").keys("/x*<CR>").is("a|b");
  });

  it("matches whole graphemes", () => {
    vim("|a👍🏽b").keys("/b<CR>").is("a👍🏽|b");
    vim("|a👍🏽 👍🏽").keys("/👍🏽<CR>").is("a|👍🏽 👍🏽");
  });

  it("E383 for an invalid pattern: the cursor stays, and n says it again, as Vim's", () => {
    const v = vim("|a(b").keys("/(b<CR>").is("|a(b");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.text).toMatch(
      /^E383: 検索パターンが正しくありません: \(b/u,
    );
    v.keys("n").is("|a(b");
    expect(v.engine.message?.text).toMatch(/^E383/u);
  });

  it("regexError", () => {
    expect(regexError("a(b|c)+\\d{2}")).toBeUndefined();
    expect(regexError("\\bfoo\\b")).toBeUndefined();
    expect(regexError("(foo")).toBeTruthy();
    expect(regexError("a\\")).toBeTruthy();
  });
});

describe("'ignorecase' and 'smartcase'", () => {
  it("match case by default", () => {
    vim("|x Foo foo").keys("/foo<CR>").is("x Foo |foo");
  });

  it("'ignorecase' ignores case, 'smartcase' unless the pattern has an uppercase letter", () => {
    const ic = { options: { "editor.ignore_case": true } };
    const both = {
      options: { "editor.ignore_case": true, "editor.smart_case": true },
    };
    vim("|x Foo foo", both).keys("/foo<CR>").is("x |Foo foo");
    vim("|x foo Foo", ic).keys("/Foo<CR>").is("x |foo Foo");
    vim("|x foo Foo", both).keys("/Foo<CR>").is("x foo |Foo");
    vim("|x FOO foo", both).keys("/\\W\\w+<CR>").is("x| FOO foo");
  });

  it("n uses the options as they are", () => {
    const v = vim("|x Foo foo Foo", {
      options: { "editor.ignore_case": true },
    });
    v.keys("/foo<CR>").is("x |Foo foo Foo");
    v.keys("n").is("x Foo |foo Foo");
  });

  it("patternMatchCase", () => {
    expect(patternMatchCase("foo", false, false)).toBe(true);
    expect(patternMatchCase("Foo", true, false)).toBe(false);
    expect(patternMatchCase("foo", true, true)).toBe(false);
    expect(patternMatchCase("Foo", true, true)).toBe(true);
    expect(patternMatchCase("\\W\\S\\D\\B", true, true)).toBe(false);
    expect(
      patternMatchCase(
        "\\p{Lu}\\u00C9\\x4A\\cJ(?<Name>x)\\k<Name>",
        true,
        true,
      ),
    ).toBe(false);
    expect(patternMatchCase("\\wÉ", true, true)).toBe(true);
  });
});

describe("'wrapscan'", () => {
  const off = { options: { "editor.wrap_scan": false } };

  it("off stops at the end and fails", () => {
    const fwd = vim("a |b a", off).keys("/a<CR>").is("a b |a");
    expect(fwd.engine.lastFailed).toBe(false);
    const bottom = vim("a b |a", off).keys("/a<CR>").is("a b |a");
    expect(bottom.engine.lastFailed).toBe(true);
    expect(bottom.engine.message?.text).toMatch(/^E385/u);
    const top = vim("|a b a", off).keys("?a<CR>").is("|a b a");
    expect(top.engine.lastFailed).toBe(true);
    expect(top.engine.message?.text).toMatch(/^E384/u);
  });

  it("on goes round and says nothing: the status bar's count says where", () => {
    const v = vim("a b |a").keys("/a<CR>").is("|a b a");
    expect(v.engine.message).toBeUndefined();
  });

  it("a count that runs out stops there", () => {
    expect(
      vim("|a x a", off).keys("3/a<CR>").is("|a x a").engine.lastFailed,
    ).toBe(true);
  });

  it("off, a cursor that cannot go on stays while the others move", () => {
    vim("|a a|a", off).keys("/a<CR>").is("a |a|a");
  });
});

describe("the last search and its history", () => {
  it("is shared, the line is remembered once, oldest first", () => {
    const v = vim("|a b c");
    v.keys("/b<CR>/c<CR>/b<CR>");
    const state = v.services?.state;
    expect(state?.get(lastSearch, v.buffer.id)).toEqual({
      pattern: "b",
      backwards: false,
      offset: undefined,
    });
    expect(state?.get(searchHistory, v.buffer.id)).toEqual(["c", "b"]);
  });

  it("remembers ? lines and offsets as typed, not an empty line", () => {
    const v = vim("a b|c");
    v.keys("?b?e<CR>//<CR>");
    expect(v.services?.state.get(searchHistory, v.buffer.id)).toEqual([
      "b?e",
      "/",
    ]);
    expect(v.services?.state.get(lastSearch, v.buffer.id)).toEqual({
      pattern: "b",
      backwards: false,
      offset: "",
    });
  });

  it("pushHistory moves an old line last and keeps 100", () => {
    expect(pushHistory(["a", "b"], "a")).toEqual(["b", "a"]);
    expect(pushHistory(["a"], "")).toEqual(["a"]);
    const hundred = Array.from({ length: 100 }, (_, i) => String(i));
    const next = pushHistory(hundred, "new");
    expect(next).toHaveLength(100);
    expect(next[0]).toBe("1");
    expect(next[99]).toBe("new");
  });
});

describe('the "/ register', () => {
  it("is the last search pattern, read-only, for a put", () => {
    const v = vim("|foo bar").keys("/ba<CR>");
    expect(v.register("/")?.values).toEqual([["ba"]]);
    v.keys('0"/P').is("b|afoo bar");
    vim("|foo bar").keys('"/P').is("|foo bar");
  });

  it("follows n with N cursors", () => {
    const v = vim("|a x\n|b x").keys("/x<CR>n");
    expect(v.register("/")?.values).toEqual([["x"]]);
  });
});
