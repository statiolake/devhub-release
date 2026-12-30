/**
 * vim-surround: `ds cs cS ys yS yss ySS` and visual `S gS`. The expected
 * results are Vim 9.1's with tpope/vim-surround and vim-repeat
 * ('noexpandtab', as there). The tag is typed as character arguments, so
 * the cases that read the prompt's text read the result instead.
 */

import { describe, expect, it } from "vitest";
import { vim as harness } from "../vim.testKit";

/** The notation of a text whose `[ ] \\` are characters, `|` its cursors. */
const n = (text: string) => text.replace(/[[\]\\]/gu, (c) => `\\${c}`);
const vim = (text: string) =>
  harness(n(text), { options: { "editor.insert_spaces": false } });
const check = (text: string, keys: string, expected: string) =>
  vim(text).keys(keys).is(n(expected));

describe("ds", () => {
  it("brackets (opening ones take the blanks inside), quotes, tags, punctuation, a C comment; a count is the n-th pair out", () => {
    check("foo( |bar ) baz", "ds(", "foo|bar baz");
    check("foo( |bar ) baz", "ds)", "foo| bar  baz");
    check("foo( |bar ) baz", "dsb", "foo| bar  baz");
    check("x = { |a: 1 };", "ds{", "x = |a: 1;");
    check("x = { |a: 1 };", "ds}", "x = | a: 1 ;");
    check("x = { |a: 1 };", "dsB", "x = | a: 1 ;");
    check("a[ |1 ]", "ds[", "a|1");
    check("a[ |1 ]", "ds]", "a| 1 ");
    check("a[ |1 ]", "dsr", "a| 1 ");
    check("List< |T >", "ds<lt>", "List|T");
    check("List< |T >", "ds>", "List| T ");
    check("List< |T >", "dsa", "List| T ");
    check('say "hel|lo" now', 'ds"', "say |hello now");
    check("say 'hel|lo' now", "ds'", "say |hello now");
    check("say `hel|lo` now", "ds`", "say |hello now");
    check('|say "hello" now', 'ds"', "say |hello now");
    check("f(a, (b|c))", "ds(", "f(a, |bc)");
    check("f(a, (b|c))", "2ds(", "f|a, (bc)");
    check("f(a, (b|c))", "ds2(", "f|a, (bc)");
    check("f(a, (b|c))", "d2s(", "f|a, (bc)");
    check("<div><p>t|ext</p></div>", "dst", "<div>|text</div>");
    check("<div><p>t|ext</p></div>", "2dst", "|<p>text</p>");
    check('<a href="x">li|nk</a>', "dst", "|link");
    check("a *b|old* c", "ds*", "a |bold c");
    check("a *|bold* c", "ds*", "a |bold c");
    check("a |*bold* c", "ds*", "a |bold c");
    check("a _x|_ c", "ds_", "a |x c");
    check("a +|x+ c", "ds+", "a |x c");
    check("a \\|x\\ c", "ds\\", "a |x c");
    harness("a \\||x\\| c").keys("ds|").is("a |x c");
    check("x /* com|ment */ y", "ds/", "x |comment y");
    check("( |a )", "ds )", "|a");
  });

  it("finding nothing to remove fails, changes nothing, and is not what . repeats", () => {
    check("(|)", "ds(", "(|)");
    check("f(|)", "ds(", "f(|)");
    check("foo(|bar)", "dsx", "foo(|bar)");
    check("foo b|ar baz", "dsw", "foo |bar baz");
    check("a |b c", "ds(", "a |b c");
    check("(a) b |c", "ds(", "(a) b |c");
    expect(vim("a |b c").keys("ds(").engine.lastFailed).toBe(true);
  });

  it("with no pair around the cursor takes the next one, as di( does", () => {
    check("(a) |b (c)", "ds(", "(a) b |c");
    check("(|a) b (c)", "ds(W.", "a b |c");
  });

  it("several lines: the lines the pair was alone on go too", () => {
    check("foo(() => {\n  |bar();\n});", "ds{", "foo(() =>\n  |bar();\n);");
    check("<div>\n  |x\n</div>", "dst", "|  x");
    check("<div>\n  |a\n  b\n</div>", "dst", "|  a\n  b");
    check("foo(\n  |a,\n  b\n)", "ds(", "foo\n  |a,\n  b");
    check("{\n  |b\n}", "ds{", "|  b");
    check("(a,\n |b)", "ds(", "|a,\n b");
  });
});

describe("cs cS", () => {
  it("the old pair for a new one", () => {
    check("call( |x )", "cs([", "call|[ x ]");
    check("call( |x )", "cs(]", "call|[x]");
    check("call( |x )", "cs){", "call|{  x  }");
    check("call( |x )", "cs(}", "call|{x}");
    check("call( |x )", "cs(b", "call|(x)");
    check("call( |x )", "cs(B", "call|{x}");
    check("call( |x )", "cs(r", "call|[x]");
    check("call( |x )", "cs(a", "call|<x>");
    check("call( |x )", "cs(>", "call|<x>");
    check("call( |x )", 'cs("', 'call|"x"');
    check('say "h|i" now', "cs\"'", "say |'hi' now");
    check("say 'h|i' now", "cs'`", "say |`hi` now");
    check('say "h|i" now', 'cs"(', "say |( hi ) now");
    check('say "h|i" now', 'cs")', "say |(hi) now");
    check("call( |x )", "cs(*", "call|*x*");
    check("call( |x )", "cs(1", "call|1x1");
    check("call( |x )", "cs(x", "call|x");
    check("call( |x )", "cs(s", "call| x");
    check("call( |x )", "cs(:", "call|:x");
    check("call( |x )", "cs(p", "cal|l\nx\n\n");
    check("call( |x )", "cs( (", "call|(  x  )");
    check("f(a, (b|c))", "2cs([", "f|[ a, (bc) ]");
    check("f(a, (b|c))", "cs2([", "f|[ a, (bc) ]");
  });

  it("a tag replacement: t T or < then the tag up to > or <CR>; the old attributes stay unless it ends in >", () => {
    check('say "h|i" now', 'cs"t<lt>em>', "say |<<em>hi</<em> now");
    check('say "h|i" now', 'cs"tem>', "say |<em>hi</em> now");
    check('say "h|i" now', 'cs"tem<CR>', "say |<em>hi</em> now");
    check('say "h|i" now', 'cs"<lt>em>', "say |<em>hi</em> now");
    check('<p id="a">h|i</p>', "csttdiv>", "|<div>hi</div>");
    check(
      '<p id="a">h|i</p>',
      'csttdiv class="x"<CR>',
      '|<div class="x" id="a">hi</div>',
    );
    check(
      '<p id="a">h|i</p>',
      'csttdiv class="x">',
      '|<div class="x">hi</div>',
    );
    check('<p id="a">h|i</p>', 'cst"', '|"hi"');
    check('<p id="a">h|i</p>', "csttbr/>", "|<br />hi");
    check("(h|i)", "cs(tbr/>", "|<br />hi");
  });

  it("w W s p surround the text object (csw( is ysiw(); cS puts the pair on lines of its own", () => {
    check("foo b|ar baz", "csw(", "foo |( bar ) baz");
    check("foo b|ar baz", 'csW"', 'foo |"bar" baz');
    check("foo b|ar baz", "csw (", "foo |(  bar  ) baz");
    check("foo b|ar baz", "csw  ", "foo | bar  baz");
    check("call( |x )", "cS([", "call|[\n\tx\n]");
    check("  call(|x)", "cS({", "  call|{\n\t  x\n  }");
  });

  it("several lines: the lines stay as they are", () => {
    check("foo(() => {\n  |bar();\n});", "cs{(", "foo(() => |(\n  bar();\n));");
    check("if (a) {\n  |b\n}", "cs{[", "if (a) |[\n  b\n]");
    check("<div>\n  |x\n</div>", "csttsection>", "|<section>\n  x\n</section>");
  });
});

describe("ys yS yss ySS", () => {
  it("an opening bracket puts blanks inside, a closing one does not; counts on ys and on the motion", () => {
    check("foo |bar baz", "ysiw(", "foo |( bar ) baz");
    check("foo |bar baz", "ysiw)", "foo |(bar) baz");
    check("foo |bar baz", "ysiwb", "foo |(bar) baz");
    check("foo |bar baz", "ysiw{", "foo |{ bar } baz");
    check("foo |bar baz", "ysiw}", "foo |{bar} baz");
    check("foo |bar baz", "ysiwB", "foo |{bar} baz");
    check("foo |bar baz", "ysiw[", "foo |[ bar ] baz");
    check("foo |bar baz", "ysiw]", "foo |[bar] baz");
    check("foo |bar baz", "ysiwr", "foo |[bar] baz");
    check("foo |bar baz", "ysiw>", "foo |<bar> baz");
    check("foo |bar baz", "ysiwa", "foo |<bar> baz");
    check("foo |bar baz", 'ysiw"', 'foo |"bar" baz');
    check("foo |bar baz", "ysiw'", "foo |'bar' baz");
    check("foo |bar baz", "ysiw`", "foo |`bar` baz");
    check("foo |bar baz", "ysiw*", "foo |*bar* baz");
    check("foo |bar baz", "ysiw_", "foo |_bar_ baz");
    check("foo |bar baz", "ysiw-", "foo |-bar- baz");
    check("foo |bar baz", "ysiw1", "foo |1bar1 baz");
    check("foo |bar baz", "ysiwx", "foo |bar baz");
    check("foo |bar baz", "ysiws", "foo | bar baz");
    check("foo |bar baz", "ysiw:", "foo |:bar baz");
    check("foo |bar baz", "ysiw (", "foo |(  bar  ) baz");
    check("foo |bar baz", "ysiw )", "foo |( bar ) baz");
    check("foo |bar baz", "ysiw  ", "foo | bar  baz");
    check("foo |bar baz", "ysw)", "foo |(bar) baz");
    check("foo |bar baz", "ys2w)", "foo |(bar baz)");
    check("foo |bar baz", "2ysw)", "foo |(bar baz)");
    check("foo |bar baz", 'ys$"', 'foo |"bar baz"');
    check("foo |bar baz", 'ys3l"', 'foo |"bar" baz');
    check("foo |bar baz", "ysfa*", "foo |*ba*r baz");
    check("foo |bar baz", "ysta*", "foo |*b*ar baz");
    check("foo |bar   baz", "ysw)", "foo |(bar)   baz");
    check("foo |bar baz", "ysaw)", "foo |(bar) baz");
    check("foo b|ar baz", "ysiW]", "foo |[bar] baz");
    check("f(|a, b)", 'ysi("', 'f(|"a, b")');
    check("f(|a, b)", 'ysa("', 'f|"(a, b)"');
    check("|foo bar", "ys/b<CR>)", "|(foo) bar");
  });

  it("a tag: t or < then the tag up to > or <CR>, a trailing / self-closing, an empty one nothing; T starts from the tag removed last", () => {
    check("foo |bar baz", "ysiwtdiv>", "foo |<div>bar</div> baz");
    check(
      "foo |bar baz",
      'ysiw<lt>div class="x">',
      'foo |<div class="x">bar</div> baz',
    );
    check(
      "foo |bar baz",
      'ysiw<lt>div class="x"<CR>',
      'foo |<div class="x">bar</div> baz',
    );
    check("foo |bar baz", "ysiwtbr/>", "foo |<br />bar baz");
    check("foo |bar baz", "ysiwt<CR>", "foo |bar baz");
    check('<p id="a">|x</p> y', "dstWysiwT<CR>", 'x |<p id="a">y</p>');
    check('<p id="a">|x</p> y', "dstWysiwT>", 'x |<p id="a">y</p>');
  });

  it("yss / ySS: the line from its first non-blank (blanks at its end stay out), count lines; yS on lines of their own, indented", () => {
    check("  foo |bar  ", "yss)", "  |(foo bar)  ");
    check("  foo |bar  ", "yss(", "  |( foo bar )  ");
    check("  foo |bar", 'yss"', '  |"foo bar"');
    check("a|b\ncd\nef", "2yss)", "|(ab\ncd)\nef");
    check("|", "yss)", "|()");
    check("  |  ", "yss)", "|()    ");
    check("  foo |bar", "ySS{", "|  {\n\t  foo bar\n  }");
    check("  foo |bar", "yS$(", "  foo |(\n\t  bar\n  )");
    check("  foo |bar", "ySiwtp>", "  foo |<p>\n\t  bar\n  </p>");
    // the indent is the buffer's: a 'shiftwidth' of spaces with 'expandtab'
    harness("  foo |bar", {
      options: {
        "editor.tab_width": 4,
        "editor.indent_width": 2,
        "editor.insert_spaces": true,
      },
    })
      .keys("ySS{")
      .is("|  {\n    foo bar\n  }");
  });

  it("a linewise motion or text object: the pair on lines of its own at the first line's indent", () => {
    check("  |foo\n  bar\n\nbaz", "ysip{", "|  {\n  foo\n  bar\n  }\n\nbaz");
    check(
      "  |foo\n  bar\n\nbaz",
      "ySip{",
      "|  {\n\t  foo\n\t  bar\n  }\n\nbaz",
    );
    check("  |foo\n  bar", "ysj(", "|  (\n  foo\n  bar\n  )");
    check("  |foo\n  bar", "yS2j{", "|  {\n\t  foo\n\t  bar\n  }");
    check("|foo\nbar", 'ysj"', '|"\nfoo\nbar\n"');
    check("|foo\nbar", "ysjtdiv>", "|<div>\nfoo\nbar\n</div>");
    check("  |foo\n  bar", "ysjp", "|  \n  foo\n  bar\n  \n  ");
    check("|foo\nbar", "ysj (", "|(\nfoo\nbar\n)");
  });
});

describe("visual S gS", () => {
  it("characterwise around the selection, linewise on lines of their own (indented), blockwise on each line; gS the other way round", () => {
    check("foo |bar baz", "veS)", "foo |(bar) baz");
    check("foo |bar baz", "veS(", "foo |( bar ) baz");
    check("foo |bar baz", 'veS"', 'foo |"bar" baz');
    check("foo |bar baz", "vegS{", "foo |{\n\tbar\n} baz");
    check("foo |bar baz", "veStem>", "foo |<em>bar</em> baz");
    check("foo |bar  baz", "vlllS)", "foo |(bar ) baz");
    check("  |foo\n  bar", "VjS{", "|  {\n\t  foo\n\t  bar\n  }");
    check("  |foo\n  bar", "VjgS{", "|  {\n  foo\n  bar\n  }");
    check("  |foo\n  bar", 'VS"', '|  "\n\t  foo\n  "\n  bar');
    check("  |foo\n  bar", "VjStdiv>", "|  <div>\n\t  foo\n\t  bar\n  </div>");
    check("|abc\ndef\nghi", "<C-v>jlS)", "|(ab)c\n(de)f\nghi");
    check("|abc\ndef\nghi", "<C-v>jlS(", "|( ab )c\n( de )f\nghi");
    check("x|abc\nydef", '<C-v>jlS"', 'x|"ab"c\ny"de"f');
    check("|ab\nabcd", "<C-v>j$S]", "|[ab]\n[abcd]");
    vim("foo |bar baz").keys("veS)").isMode("normal");
  });

  it("S is no longer substitute-line in visual mode; R still is, and S in normal mode", () => {
    check("|ab\ncd", "VRx<Esc>", "|x\ncd");
    check("|ab\ncd", "Sx<Esc>", "|x\ncd");
  });
});

describe("undo, . and cancelling", () => {
  it("one undo step each", () => {
    const undo = (text: string, keys: string, changed: string) => {
      const v = vim(text).keys(keys).is(n(changed));
      v.keys("u");
      expect(v.buffer.getValue(), `${keys} u`).toBe(text.replace("|", ""));
      v.keys("<C-r>");
      expect(v.buffer.getValue(), `${keys} u <C-r>`).toBe(
        changed.replace("|", ""),
      );
    };
    undo("a (|b) c", "ds(", "a |b c");
    undo("a (|b) c", "cs([", "a |[ b ] c");
    undo("a <p>|b</p> c", 'csttdiv class="x">', 'a |<div class="x">b</div> c');
    undo("a |b c", "ysiw)", "a |(b) c");
    undo("  a |b", "ySS{", "|  {\n\t  a b\n  }");
    undo("|ab\ncd", '<C-v>jS"', '|"a"b\n"c"d');
    undo("{\n  |b\n}", "ds{", "|  b");
  });

  it(". repeats ds, cs and ys (the tag too, without asking again), with their count; visual S on as much text from the cursor", () => {
    check("(|a) (b)", "ds(w.", "a |b");
    check("(|a) (b)", "cs([f(.", "[ a ] |[ b ]");
    check("|a b", "ysiw)W.", "(a) |(b)");
    check("|a\nb", "yss)j.", "(a)\n|(b)");
    check("|a b c", 'ysiw"W.W.', '"a" "b" |"c"');
    check("((|a)) ((b))", "2ds(fb.", "(a) |(b)");
    check("|a\nb\nc\nd", "2yss)jj.", "(a\nb)\n|(c\nd)");
    check("<p>|a</p> <p>b</p>", "csttem>fb.", "<em>a</em> |<em>b</em>");
    check("|a b", "ysiwtx>W.", "<x>a</x> |<x>b</x>");
    check("|a b", "ysiw (fb.", "(  a  ) |(  b  )");
    check("|ab cd", "vlS)W.", "(ab) |(cd)");
    check("|ab\ncd", 'VS"3j.', '"\n\tab\n"\n|"\n\tcd\n"');
    // a count with . replaces the one recorded
    check("|a b c d", "ysw)W3.", "(a) |(b c d)");
  });

  it("Esc, or a key that is no character, cancels at every step, and nothing changes", () => {
    for (const keys of [
      "ys<Esc>",
      "ysiw<Esc>",
      "yss<Esc>",
      "ds<Esc>",
      "cs<Esc>",
      "cs(<Esc>",
      "ysiw <Esc>",
      "ysiwt<Esc>",
      "ysiwtdiv<Esc>",
      "cs(t<Esc>",
      "ysiw<Left>",
      "ds2<Esc>",
    ]) {
      const v = vim("(a |b c)").keys(keys);
      expect(v.buffer.getValue(), keys).toBe("(a b c)");
      expect(v.engine.pending, keys).toBe(false);
      expect(v.mode, keys).toBe("normal");
    }
    // <Esc> cancels the pending S first, as after `vf`: visual mode stays
    expect(
      vim("(a |b c)").keys("veS<Esc>").isMode("visual").buffer.getValue(),
    ).toBe("(a b c)");
    // and . still repeats what came before
    check("(|a) (b) (c)", "ds(Wcs(<Esc>.", "a |b (c)");
  });
});

describe("macros", () => {
  it("record the surround commands, the tag included", () => {
    check("|a b c", "qqysiwtem>Wq@q", "<em>a</em> <em>b</em> |c");
    check("|(a) (b) (c)", "qqcs(]Wq2@q", "[a] [b] [c|]");
    check('|"a" "b"', 'qqds"Wq@q', "a |b");
  });
});

describe("N cursors", () => {
  it("ys surrounds at every cursor, in one undo step", () => {
    const v = vim("|aa bb\n|cc dd\n‖ee ff").keys("ysiw)");
    v.is("|(aa) bb\n|(cc) dd\n‖(ee) ff");
    v.keys("u");
    expect(v.buffer.getValue()).toBe("aa bb\ncc dd\nee ff");
    vim("|a\n‖b").keys("yss]").is(n("|[a]\n‖[b]"));
  });

  it("ds and cs at every cursor; cursors inside one pair find it once", () => {
    vim("(|a) (‖b)").keys("ds(").is("|a ‖b");
    vim("(|a ‖b) c").keys("ds(").is("‖a b c");
    vim('"|a" "‖b"').keys("cs\"'").is("|'a' ‖'b'");
    expect(vim("a|b‖c d").keys("csw]").buffer.getValue()).toBe("[abc] d");
    vim("<p>|a</p> <i>‖b</i>").keys("csttem>").is("|<em>a</em> ‖<em>b</em>");
  });

  it("a pair overlapping one found already fails at its cursor; with none anywhere ds fails", () => {
    expect(vim("(|a (‖b))").keys("ds(").buffer.getValue()).toBe("a (b)");
    const v = vim("|a ‖b").keys("ds(");
    v.is("|a ‖b");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("visual S around every selection", () => {
    harness("[a|b] [c‖d]").keys("S)").is("|(ab) ‖(cd)");
  });
});
