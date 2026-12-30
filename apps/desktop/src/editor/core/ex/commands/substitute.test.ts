import { noGitLines } from "../../gitLines";
import { describe, expect, it } from "vitest";
import { vim } from "../../vim.testKit";
import {
  endSubstitutePreview,
  expandReplacement,
  parseReplacement,
  parseSubstitute,
  previewSubstitute,
  showSubstitutePreview,
  substituteLinePreview,
} from "./substitute";
import type { CommandContext } from "../../context";
import {
  noFloats,
  noLanguageFeatures,
  noPrompts,
  noPickers,
} from "../../languageFeatures";
import { lastSearch } from "../../search";

function sub(text: string, ex: string, expected: string, options = {}): void {
  const v = vim(`|${text.replace(/[[\]]/gu, "\\$&")}`, { options });
  v.keys(`:${ex}<CR>`);
  expect(v.buffer.getValue(), ex).toBe(expected);
}

describe("parseSubstitute", () => {
  it("the argument", () => {
    expect(parseSubstitute("/a/b/g")).toMatchObject({
      pattern: "a",
      replacement: "b",
      flags: "g",
      count: undefined,
      upTo: "flags",
    });
    expect(parseSubstitute("#a/b#c#gi 3")).toMatchObject({
      pattern: "a/b",
      replacement: "c",
      flags: "gi",
      count: 3,
      upTo: "flags",
    });
    expect(parseSubstitute("/a\\/b/c")).toMatchObject({
      pattern: "a\\/b",
      replacement: "c",
      flags: "",
      count: undefined,
      upTo: "replacement",
    });
    expect(parseSubstitute("?a\\?b?\\??")).toMatchObject({
      pattern: "a\\?b",
      replacement: "?",
    });
    expect(parseSubstitute(".a\\.b.x.")).toMatchObject({ pattern: "a\\.b" });
    expect(parseSubstitute("#a\\#b#x#")).toMatchObject({ pattern: "a#b" });
    expect(parseSubstitute("/a/b")).toMatchObject({
      pattern: "a",
      replacement: "b",
      upTo: "replacement",
    });
    expect(parseSubstitute("/a/")).toMatchObject({
      pattern: "a",
      replacement: "",
    });
    expect(parseSubstitute("/a")).toMatchObject({
      pattern: "a",
      replacement: "",
      flags: "",
      upTo: "pattern",
    });
    expect(parseSubstitute(" g")).toEqual({ flags: "g", count: undefined });
    expect(parseSubstitute("&")).toEqual({ flags: "&", count: undefined });
    expect(parseSubstitute("/a/b/g x").trailing).toBe("x");
  });

  it("replacement strings", () => {
    const run = (r: string, groups: string[]) =>
      expandReplacement(parseReplacement(r), groups);
    expect(run("$2$1", ["ab", "a", "b"])).toBe("ba");
    expect(run("[$&]\\0", ["b"])).toBe("[b]b");
    expect(run("\\U$1!\\E$1", ["x", "ab"])).toBe("AB!ab");
    expect(run("$$\\t\\n", ["x"])).toBe("$\t\n");
  });
});

describe(":s", () => {
  it("groups, $& and the case operators", () => {
    sub("ab", "s/(a)(b)/$2$1/", "ba");
    sub("abc", "s/b/[$&]/", "a[b]c");
    sub("foo bar", "s/(\\w+)/\\u$1/g", "Foo Bar");
    sub("ßﬁ", "s/(.+)/\\U$1/", "ßﬁ");
    sub("foo bar", "s/(foo)/\\U$1!/", "FOO! bar");
    sub("FOO", "s/(F)(OO)/$1\\L$2/", "Foo");
    sub("a,b", "s/,/\\n/", "a\nb");
    sub("a,b", "s/,/\\t/", "a\tb");
    sub("a.b", "s/\\./$$/", "a$b");
  });

  it("multiline patterns, ranges, flags and smartcase", () => {
    sub("a\nb\nc", "%s/a\\nb/x/", "x\nc");
    sub("a1\na2\na3", "2,3s/a/b/", "a1\nb2\nb3");
    sub("aa\naa", "%s/a/b/", "ba\nba");
    sub("aa\naa", "%s/a/b/g", "bb\nbb");
    sub("Aa", "s/a/x/gi", "xx");
    sub("Aa", "s/a/x/gI", "Ax", { "editor.ignore_case": true });
    sub("Aa", "s/a/x/g", "xx", {
      "editor.ignore_case": true,
      "editor.smart_case": true,
    });
    sub("Aa", "s/A/x/g", "xa", {
      "editor.ignore_case": true,
      "editor.smart_case": true,
    });
    sub("foo foobar", "s/\\bfoo\\b/X/g", "X foobar");
  });

  it("any punctuation delimits; escaped in the pattern it means what it does in Neovim's", () => {
    // The character itself (in Neovim `%`, `@` and `_` begin operators we have not) …
    for (const d of "!#$%'*,-./:;?@[]^_`}~")
      sub(`a${d}b ab axb`, `s${d}a\\${d}b${d}X\\${d}Y${d}g`, `X${d}Y ab axb`);
    // … but for its operators.
    sub("a+b aab", "s+a\\+b+X+g", "a+b X");
    sub("a=b ab b", "s=a\\=b=X=g", "a=X X X");
    sub("abab(", "s(\\(ab)*(X(", "X(");
    sub("abab)", "s)(ab\\)*)X)", "X)");
    sub("aaa", "s{a\\{2}{X{", "Xa");
    sub("aaa", "s}a{2\\}}X}", "Xa");
    sub("ab b", "s<\\<b<X<g", "ab X");
    sub("ba b", "s>b\\>>X>g", "ba X");
  });

  it("a delimiter inside […] does not end the pattern", () => {
    sub("a/b a.b", "s/a[/]b/X/g", "X a.b");
    sub("a/b a#b", "s#a[^#]b#X#g", "X a#b");
    sub("a]b a-b", "s-a[\\]\\-]b-X-g", "X X");
    expect(parseSubstitute("/a[/x/").upTo).toBe("pattern");
  });

  it("the pattern is shown as it was typed", () => {
    const v = vim("|b").keys(":s+a\\+b+x+<CR>");
    expect(v.engine.message?.text).toBe("見つかりません: a\\+b");
  });

  it("an empty match right after a match is none", () => {
    sub("baab", "s/a*/X/g", "XbXb");
  });

  it("empty matches stop at the end of the line", () => {
    sub("abc", "s/x*/-/g", "-a-b-c");
    sub("abc", "s/$/!/", "abc!");
    sub("a\n\nb", "%s/^/>/", ">a\n>\n>b");
  });

  it("a count takes lines from the range's last", () => {
    sub("a\na\na\na", "s/a/b/ 2", "b\nb\na\na");
    sub("a\na\na\na", "2s/a/b/g 2", "a\nb\nb\na");
  });

  it("errors: not found, invalid, trailing, no previous", () => {
    const v = vim("|a");
    v.keys(":s/x/y/<CR>");
    expect(v.engine.message).toEqual({
      text: "見つかりません: x",
      code: "E486",
      error: true,
    });
    v.keys(":s/x/y/e<CR>");
    expect(v.engine.lastFailed).toBe(false);
    v.keys(":s/(/y/<CR>");
    expect(v.engine.message?.code).toBe("E383");
    v.keys(":s/a/b/ x<CR>");
    expect(v.engine.message?.text).toBe("余分な文字があります: x");
    v.is("|a");
    const w = vim("|a");
    w.keys(":s<CR>");
    expect(w.engine.message?.text).toBe("以前の置換がありません");
    w.keys(":s//b/<CR>");
    expect(w.engine.message?.text).toBe("以前の検索パターンがありません");
  });

  it("a pattern that does not compile is the last search and the last substitute, as Vim's", () => {
    for (const again of ["n", ":&&<CR>", ":s//z/<CR>"]) {
      const v = vim("|a b").keys("/b<CR>0:s/a/x/<CR>:s/(/y/<CR>").keys(again);
      expect(v.engine.message?.text).toMatch(/^[^:]*: \(/u);
      v.is("|x b");
    }
  });

  it("n counts, p # l print, the report", () => {
    const v = vim("|a a\na");
    v.keys(":%s/a//gn<CR>");
    expect(v.engine.message?.text).toBe("3 箇所該当しました (計 2 行内)");
    v.is("|a a\na");
    v.keys(":s/a/b/p<CR>");
    expect(v.engine.message?.text).toBe("b a");
    v.keys(":s/a/b/#<CR>");
    expect(v.engine.message?.text).toBe("1\tb b");
    v.keys(":%s/b/\\t/gl<CR>");
    expect(v.engine.message?.text).toBe("^I ^I$");
    const w = vim("|a\na\na");
    w.keys(":%s/a/b/<CR>");
    expect(w.engine.message?.text).toBe("3 箇所置換しました (計 3 行内)");
  });

  it("one undo step; the cursor goes to the last substituted line", () => {
    const v = vim("|a\n  a\nc");
    v.keys(":%s/a/b/<CR>").is("b\n  |b\nc");
    v.keys("u").is("|a\n  a\nc");
  });

  it("sets the last search; // and \\& use it", () => {
    const v = vim("|a b a");
    v.keys(":s/a/x/<CR>").is("|x b a");
    v.keys("n").is("x b |a");
    v.keys(":s//y/<CR>").is("|x b y");
  });

  it("N cursors: each cursor's line once, the cursor on its line", () => {
    const v = vim("|a\nb\n‖a\na");
    v.keys(":s/a/x/<CR>").is("|x\nb\n‖x\na");
    const w = vim("a|a\nb\n‖a");
    w.keys(":s/a/x/g<CR>");
    expect(w.buffer.getValue()).toBe("xx\nb\nx");
  });
});

describe(":& :&& :~ & g&", () => {
  it(":& repeats without flags, :&& with them", () => {
    sub("aa\naa\naa", "s/a/b/g|+1&&|+1&", "bb\nbb\nba");
  });

  it(":& takes new flags; :~ uses the last search pattern", () => {
    const v = vim("|aa\naa\nbb");
    v.keys(":s/a/x/<CR>:2&g<CR>").is("xa\n|xx\nbb");
    v.keys("/b<CR>:3~<CR>");
    expect(v.buffer.getValue()).toBe("xa\nxx\nxb");
  });

  it("& and g&", () => {
    const v = vim("|aa\naa\naa");
    // Both keep the flags of the last substitute.
    v.keys(":s/a/b/g<CR>j&").is("bb\n|bb\naa");
    v.keys("g&").is("bb\nbb\n|bb");
    v.keys(":2s/b/c/<CR>jg&").is("cb\ncc\n|cb");
  });

  it("\\& is the last substitute pattern in a range", () => {
    const v = vim("|a\nb\na\nb");
    v.keys(":s/b/B/e<CR>");
    v.keys(":\\&s/b/c/<CR>").is("a\n|c\na\nb");
  });
});

describe("editor.incremental_command preview", () => {
  it("draws the matches of the typed :s, nothing for a half-typed one", () => {
    const v = vim("|ab ab\nab");
    const host = {
      buffer: v.buffer,
      view: v.view,
      option: v.optionOf.bind(v),
    };
    const spans = [{ start: 1, end: 2 }];
    expect(previewSubstitute(host, spans, "/b/x/g")).toHaveLength(3);
    expect(previewSubstitute(host, spans, "/b")).toHaveLength(2);
    expect(previewSubstitute(host, spans, "/(")).toEqual([]);
    expect(previewSubstitute(host, spans, "")).toEqual([]);
    showSubstitutePreview(host, spans, "/b/x/");
    endSubstitutePreview(host);
  });

  it("the typed line: the spans of its :s as it would run, nothing changed", () => {
    const v = vim("|ab\nab\n‖cab\nab");
    const services = v.services as NonNullable<typeof v.services>;
    const ctx: CommandContext = {
      buffer: v.buffer,
      view: v.view,
      mode: v.mode,
      cursors: v.cursors,
      count: undefined,
      register: undefined,
      chars: [],
      line: undefined,
      option: v.optionOf.bind(v),
      get: (ref) => services.state.get(ref, v.buffer.id),
      set: () => undefined,
      message: () => undefined,
      output: () => undefined,
      error: () => undefined,
      fail: () => undefined,
      language: { id: "plaintext" },
      features: noLanguageFeatures,
      gitLines: noGitLines,
      floats: noFloats,
      pickers: noPickers,
      prompts: noPrompts,
    };
    const registry = services.registry;
    const of = (line: string) => substituteLinePreview(ctx, line, registry);
    // no range: each cursor's line
    expect(of("s/a/x/")).toEqual({
      spans: [
        { start: 1, end: 1 },
        { start: 3, end: 3 },
      ],
      args: "/a/x/",
    });
    expect(of("%s/b")?.spans).toEqual([{ start: 1, end: 4 }]);
    // the last command of the line; a pattern address is searched
    expect(of("noh | /c/,$s/a")?.spans).toEqual([{ start: 3, end: 4 }]);
    expect(services.state.get(lastSearch, v.buffer.id)).toBeUndefined();
    expect(of("d")).toBeUndefined();
    expect(of("9s/a")).toBeUndefined();
    expect(of("s/a/b/ | ")).toBeUndefined();
    expect(v.engine.message).toBeUndefined();
  });

  it("\\& before any :s is E33", () => {
    const v = vim("|a");
    v.keys(":\\&s/a/b/<CR>");
    expect(v.engine.message?.text).toBe("以前の置換がありません");
  });
});

describe(":s///c asks for each match", () => {
  it("y n a q l <Esc>", () => {
    vim("|aaa\naa").keys(":%s/a/b/gc<CR>yny").is("bab\n|aa");
    vim("|aaa\naa").keys(":%s/a/b/gc<CR>ya").is("bbb\n|bb");
    vim("|aaa\naa").keys(":%s/a/b/gc<CR>nq").is("|aaa\naa");
    vim("|aaa\naa").keys(":%s/a/b/gc<CR>nl").is("|aba\naa");
    vim("a|aa\naa").keys(":%s/a/b/gc<CR>nnnnn").is("a|aa\naa");
    vim("|aaa\naa").keys(":%s/a/b/c<CR>yy").is("baa\n|ba");
  });

  it("the question: the replacement, the match, its answers; <Esc> stops; one undo step", () => {
    const v = vim("|aaa");
    v.keys(":s/a/b$&/gc<CR>y");
    const q = v.engine.question;
    expect(q?.text).toBe("置換後");
    expect(q?.quoted).toBe("ba");
    // the second match, after the first replacement
    expect(q?.range).toEqual({
      startLineNumber: 1,
      startColumn: 3,
      endLineNumber: 1,
      endColumn: 4,
    });
    expect(
      q?.answers.filter((a) => a.hidden !== true).map((a) => a.key),
    ).toEqual(["y", "n", "a", "l", "q", "<C-e>", "<C-y>"]);
    v.is("ba|aa");
    // keys that answer nothing are dropped
    v.keys("xd");
    expect(v.engine.question).toBeDefined();
    v.keys("<Esc>");
    expect(v.engine.question).toBeUndefined();
    v.is("|baaa");
    v.keys("u").is("|aaa");
  });

  it("a replacement with a line break: the matches after it move with it", () => {
    vim("|a,b,c").keys(":s/,/\\n/gc<CR>yy").is("a\nb\n|c");
    vim("|a,b,c\nx,y").keys(":%s/,/\\n/gc<CR>nyy").is("a,b\nc\nx\n|y");
  });

  it("many replacements say so; n counts and asks nothing", () => {
    const v = vim("|a a a a");
    v.keys(":s/a/b/gc<CR>a");
    v.is("|b b b b");
    expect(v.engine.message?.text).toBe("4 箇所置換しました (計 1 行内)");
    const w = vim("|a a");
    w.keys(":s/a/b/gcn<CR>");
    expect(w.engine.question).toBeUndefined();
    expect(w.engine.message?.text).toBe("2 箇所該当しました (計 1 行内)");
  });

  it("<C-e> and <C-y> scroll, and ask again", () => {
    const v = vim(`|x\nx\n${"a\n".repeat(30)}a`, { view: { height: 5 } });
    v.keys(":%s/a/b/c<CR><C-e>");
    expect(v.view.visibleViewLines().first).toBe(2);
    expect(v.engine.question).toBeDefined();
    v.keys("<C-y>");
    expect(v.view.visibleViewLines().first).toBe(1);
    v.keys("q");
    expect(v.engine.question).toBeUndefined();
  });

  it("it ends its line: not before |, not in :g, not from fed keys", () => {
    const v = vim("|ab\nab");
    v.keys(":s/a/x/c | s/b/y/<CR>");
    expect(v.engine.question).toBeUndefined();
    expect(v.engine.message?.text).toMatch(/コマンド行の最後に置き/u);
    v.is("|ab\nab");
    v.keys(":g/a/s//x/c<CR>");
    expect(v.engine.question).toBeUndefined();
    expect(v.engine.lastFailed).toBe(true);
    v.is("|ab\nab");
    v.keys(":norm :s/a/x/c\r<CR>");
    expect(v.engine.question).toBeUndefined();
    expect(v.buffer.getValue()).toBe("ab\nab");
  });

  it("with N cursors: each cursor's line, one cursor after", () => {
    vim("|ab\nab\n‖ab").keys(":s/a/x/c<CR>yy").is("xb\nab\n|xb");
  });
});

describe(":s///c and the text changing meanwhile", () => {
  it("an answer after a change from outside asks no more and changes nothing", () => {
    const v = vim("|aaa");
    v.keys(":s/a/b/gc<CR>");
    expect(v.engine.question).toBeDefined();
    // an Agent's write, reloaded into the buffer
    v.buffer.pushEditOperations(
      {
        cursors: [
          {
            head: { lineNumber: 1, column: 1 },
            anchor: { lineNumber: 1, column: 1 },
          },
        ],
        primary: 0,
      },
      [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1,
          },
          text: "x",
        },
      ],
      () => ({
        cursors: [
          {
            head: { lineNumber: 1, column: 1 },
            anchor: { lineNumber: 1, column: 1 },
          },
        ],
        primary: 0,
      }),
    );
    v.keys("y");
    expect(v.engine.question).toBeUndefined();
    expect(v.engine.message?.text).toBe(
      "質問の待機中にテキストが変更されました",
    );
    expect(v.buffer.getValue()).toBe("xaaa");
    v.keys("y");
    expect(v.buffer.getValue()).toBe("xaaa");
  });
});

describe(":s and line breaks", () => {
  it("\\s takes none of them", () => {
    const v = vim("|a \n\nb ").keys(":%s/\\s+$//<CR>");
    expect(v.buffer.getValue()).toBe("a\n\nb");
  });
  it("a count takes one after another", () => {
    const v = vim("|a\nb\nc\nd").keys(":s/\\n//3<CR>");
    expect(v.buffer.getValue()).toBe("abcd");
  });
  it("| in the pattern is the pattern's, after it the next command", () => {
    vim("|foo\nbar").keys(":%s/foo|bar/x/|1d<CR>").is("|x");
  });
});
