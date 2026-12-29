import { describe, expect, it } from "vitest";
import { vim as harness, type Vim } from "../vim.testKit";
import type { OptionRef, StateRef } from "../context";
import {
  allMatches,
  endIncsearch,
  followScroll,
  incsearchPreview,
  refreshHighlights,
  typedSearchCount,
  searchHighlights,
  showIncsearch,
  type HighlightHost,
} from "./highlight";

/** The host a page would hand the highlights: the harness's buffer, view, options and state. */
function host(v: Vim): HighlightHost {
  const services = v.services;
  if (!services) throw new Error("no services");
  return {
    buffer: v.buffer,
    view: v.view,
    option: <T extends boolean | number | string>(ref: OptionRef<T>) =>
      services.options.get(ref.key, v.buffer) as T,
    get: <T>(ref: StateRef<T>) => services.state.get(ref, v.buffer.id),
  };
}

/** The host with the engine's state writable, as the page's is. */
function hostWithSet(v: Vim): HighlightHost {
  const services = v.services;
  if (!services) throw new Error("no services");
  return {
    ...host(v),
    set: <T>(ref: StateRef<T>, value: T) => {
      services.state.set(ref, v.buffer.id, value);
    },
  };
}

const r = (l: number, c: number, el: number, ec: number) => ({
  startLineNumber: l,
  startColumn: c,
  endLineNumber: el,
  endColumn: ec,
});

describe("allMatches", () => {
  it("lists non-overlapping, non-empty matches across lines", () => {
    const v = harness("|foo foo\nfoo");
    const found = allMatches(v.buffer, { pattern: "foo", matchCase: true });
    expect(found.map((m) => [m.startLineNumber, m.startColumn])).toEqual([
      [1, 1],
      [1, 5],
      [2, 1],
    ]);
    expect(allMatches(v.buffer, { pattern: "x*", matchCase: true })).toEqual(
      [],
    );
    expect(
      allMatches(v.buffer, { pattern: "o\\nf", matchCase: true }),
    ).toHaveLength(1);
  });
});

describe("'hlsearch'", () => {
  it("draws every match of the last search, only when the option is on", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    expect(searchHighlights(host(v))).toEqual([r(1, 1, 1, 4), r(1, 9, 1, 12)]);
    refreshHighlights(host(v));
    expect(v.view.highlights.get("search")).toHaveLength(2);
    const off = harness("|foo bar foo");
    off.keys("/foo<CR>");
    expect(searchHighlights(host(off))).toEqual([]);
  });

  it("follows ignorecase and smartcase", () => {
    const v = harness("|Foo foo", {
      options: {
        "editor.highlight_search": true,
        "editor.ignore_case": true,
        "editor.smart_case": true,
      },
    });
    v.keys("/foo<CR>");
    expect(searchHighlights(host(v))).toHaveLength(2);
    v.keys("/Foo<CR>");
    expect(searchHighlights(host(v))).toEqual([r(1, 1, 1, 4)]);
  });

  it("draws the matches on screen and a window's height around it, and again when a scroll leaves them", () => {
    const text = Array.from({ length: 100 }, () => "foo").join("\n");
    const v = harness(`|${text}`, {
      options: { "editor.highlight_search": true },
      view: { height: 10 },
    });
    v.keys("/foo<CR>");
    const lines = () =>
      (v.view.highlights.get("search") ?? []).map((one) => one.startLineNumber);
    // Rows 1-10 on screen: lines 1-20 drawn (none above the first).
    expect(Math.min(...lines())).toBe(1);
    expect(Math.max(...lines())).toBe(20);
    v.view.top = 8;
    followScroll(host(v));
    // Still among those drawn: nothing new.
    expect(Math.max(...lines())).toBe(20);
    v.view.top = 50;
    followScroll(hostWithSet(v));
    expect(Math.min(...lines())).toBe(40);
    expect(Math.max(...lines())).toBe(69);
  });

  it("draws nothing before a search", () => {
    const v = harness("|foo", { options: { "editor.highlight_search": true } });
    expect(searchHighlights(host(v))).toEqual([]);
  });
});

describe("CTRL-L and :noh", () => {
  it("CTRL-L clears the highlights until a new search", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    v.keys("<C-l>");
    expect(v.view.highlights.get("search")).toEqual([]);
    expect(searchHighlights(host(v))).toEqual([]);
    v.keys("/foo<CR>");
    expect(searchHighlights(host(v))).toHaveLength(2);
  });

  it(":noh and :nohlsearch do the same", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    v.keys(":noh<CR>");
    expect(v.view.highlights.get("search")).toEqual([]);
    v.keys("/bar<CR>");
    expect(searchHighlights(host(v))).toHaveLength(1);
    v.keys(":nohlsearch<CR>");
    expect(searchHighlights(host(v))).toEqual([]);
  });

  it("n and N after :noh draw again", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>:noh<CR>");
    expect(searchHighlights(host(v))).toEqual([]);
    v.keys("n");
    expect(searchHighlights(host(v))).toHaveLength(2);
    v.keys("<C-l>N");
    expect(searchHighlights(host(v))).toHaveLength(2);
  });

  it("run once with N cursors", () => {
    const v = harness("|foo\n|foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    v.keys("<C-l>");
    expect(v.view.highlights.get("search")).toEqual([]);
    v.keys(":noh<CR>");
    expect(v.cursors.cursors).toHaveLength(2);
  });
});

describe("'incsearch'", () => {
  it("previews the match the search would go to", () => {
    const v = harness("|foo\nbar foo");
    const p = incsearchPreview(host(v), "foo", "/", {
      lineNumber: 1,
      column: 1,
    });
    expect(p?.current).toEqual(r(2, 5, 2, 8));
    expect(p?.all).toHaveLength(2);
    const back = incsearchPreview(host(v), "bar", "?", {
      lineNumber: 1,
      column: 1,
    });
    expect(back?.current).toEqual(r(2, 1, 2, 4));
  });

  it("previews nothing for an empty, invalid or unmatched pattern", () => {
    const v = harness("|foo");
    const at = { lineNumber: 1, column: 1 };
    expect(incsearchPreview(host(v), "", "/", at)).toBeUndefined();
    expect(incsearchPreview(host(v), "(", "/", at)).toBeUndefined();
    expect(incsearchPreview(host(v), "zzz", "/", at)).toBeUndefined();
  });

  it("an offset is not part of the pattern", () => {
    const v = harness("|a foo");
    const p = incsearchPreview(host(v), "foo/e", "/", {
      lineNumber: 1,
      column: 1,
    });
    expect(p?.current).toEqual(r(1, 3, 1, 6));
  });

  it("showIncsearch draws it, endIncsearch drops it; 'noincsearch' draws nothing", () => {
    const v = harness("|foo\nbar foo", {
      options: { "editor.highlight_search": true },
    });
    const at = { lineNumber: 1, column: 1 };
    expect(showIncsearch(host(v), "foo", "/", at)).toEqual({
      lineNumber: 2,
      column: 5,
    });
    expect(v.view.highlights.get("incsearch")).toEqual([r(2, 5, 2, 8)]);
    expect(v.view.highlights.get("search")).toHaveLength(2);
    endIncsearch(host(v));
    expect(v.view.highlights.get("incsearch")).toEqual([]);
    const off = harness("|foo\nbar foo", {
      options: { "editor.incremental_search": false },
    });
    expect(showIncsearch(host(off), "foo", "/", at)).toBeUndefined();
    expect(off.view.highlights.has("incsearch")).toBe(false);
  });
});

describe("'hlsearch' is drawn after every input", () => {
  const drawn = (v: Vim) => v.view.highlights.get("search") ?? [];

  it("after a search, n, an edit and :noh", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    expect(drawn(v)).toEqual([r(1, 1, 1, 4), r(1, 9, 1, 12)]);
    v.keys(":noh<CR>");
    expect(drawn(v)).toEqual([]);
    v.keys("n");
    expect(drawn(v)).toHaveLength(2);
    v.keys("0dw");
    expect(drawn(v)).toEqual([r(1, 5, 1, 8)]);
    v.keys("u");
    expect(drawn(v)).toHaveLength(2);
    v.keys("Afoo");
    expect(drawn(v)).toHaveLength(3);
  });

  it("after the option changes (set directly: no :set here), at the next key", () => {
    const v = harness("|foo bar foo");
    v.keys("/foo<CR>");
    expect(drawn(v)).toEqual([]);
    v.services?.options.set(
      "editor.highlight_search",
      true,
      "global",
      v.buffer,
    );
    v.keys("<F12>");
    expect(drawn(v)).toHaveLength(2);
    v.services?.options.set(
      "editor.highlight_search",
      false,
      "global",
      v.buffer,
    );
    v.keys("<F12>");
    expect(drawn(v)).toEqual([]);
  });

  it("only when what it shows changed", () => {
    const v = harness("|foo bar foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    let calls = 0;
    const set = v.view.setHighlights.bind(v.view);
    v.view.setHighlights = (kind, ranges) => {
      if (kind === "search") calls++;
      set(kind, ranges);
    };
    v.keys("lllhhjk");
    expect(calls).toBe(0);
    v.keys("x");
    expect(calls).toBe(1);
  });

  it("with N cursors, once", () => {
    const v = harness("|foo\n|foo", {
      options: { "editor.highlight_search": true },
    });
    v.keys("/foo<CR>");
    expect(drawn(v)).toHaveLength(2);
  });
});

describe("typedSearchCount: what a search line finds, for its field", () => {
  const at = { lineNumber: 1, column: 1 };

  it("is the match the search goes to among all of them", () => {
    const v = harness("|foo\nbar foo\nfoo");
    expect(typedSearchCount(host(v), "foo", "/", at)).toEqual({
      kind: "count",
      index: 2,
      total: 3,
    });
    // backward from the first line wraps to the last match
    expect(typedSearchCount(host(v), "foo", "?", at)).toEqual({
      kind: "count",
      index: 3,
      total: 3,
    });
  });

  it("is 0/0 when there is none, invalid for a pattern that does not compile, nothing for an empty line", () => {
    const v = harness("|foo");
    expect(typedSearchCount(host(v), "zzz", "/", at)).toEqual({
      kind: "count",
      index: 0,
      total: 0,
    });
    expect(typedSearchCount(host(v), "(", "/", at)?.kind).toBe("invalid");
    expect(typedSearchCount(host(v), "", "/", at)).toBeUndefined();
  });

  it("counts with 'ignorecase' and 'smartcase', and leaves the offset out", () => {
    const v = harness("|Foo foo", {
      options: { "editor.ignore_case": true, "editor.smart_case": true },
    });
    expect(typedSearchCount(host(v), "foo/e", "/", at)).toEqual({
      kind: "count",
      index: 2,
      total: 2,
    });
    expect(typedSearchCount(host(v), "Foo", "/", at)).toEqual({
      kind: "count",
      index: 1,
      total: 1,
    });
  });
});
