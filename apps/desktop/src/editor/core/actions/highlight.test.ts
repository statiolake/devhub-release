import { describe, expect, it } from "vitest";
import { vim as harness, type Vim } from "../testing/vim";
import type { OptionRef, StateRef } from "../context";
import {
  allMatches,
  endIncsearch,
  incsearchPreview,
  refreshHighlights,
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
      services.options.get(ref.name, v.buffer) as T,
    get: <T>(ref: StateRef<T>) => services.state.get(ref, v.buffer.id),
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
    const found = allMatches(v.buffer, "foo", true);
    expect(found.map((m) => [m.start.lineNumber, m.start.column])).toEqual([
      [1, 1],
      [1, 5],
      [2, 1],
    ]);
    expect(allMatches(v.buffer, "x*", true)).toEqual([]);
    expect(allMatches(v.buffer, "o\\nf", true)).toHaveLength(1);
  });
});

describe("'hlsearch'", () => {
  it("draws every match of the last search, only when the option is on", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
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
      options: { hlsearch: true, ignorecase: true, smartcase: true },
    });
    v.keys("/foo<CR>");
    expect(searchHighlights(host(v))).toHaveLength(2);
    v.keys("/Foo<CR>");
    expect(searchHighlights(host(v))).toEqual([r(1, 1, 1, 4)]);
  });

  it("draws nothing before a search", () => {
    const v = harness("|foo", { options: { hlsearch: true } });
    expect(searchHighlights(host(v))).toEqual([]);
  });
});

describe("CTRL-L and :noh", () => {
  it("CTRL-L clears the highlights until a new search", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
    v.keys("/foo<CR>");
    v.keys("<C-l>");
    expect(v.view.highlights.get("search")).toEqual([]);
    expect(searchHighlights(host(v))).toEqual([]);
    v.keys("/foo<CR>");
    expect(searchHighlights(host(v))).toHaveLength(2);
  });

  it(":noh and :nohlsearch do the same", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
    v.keys("/foo<CR>");
    v.keys(":noh<CR>");
    expect(v.view.highlights.get("search")).toEqual([]);
    v.keys("/bar<CR>");
    expect(searchHighlights(host(v))).toHaveLength(1);
    v.keys(":nohlsearch<CR>");
    expect(searchHighlights(host(v))).toEqual([]);
  });

  it("n and N after :noh draw again", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
    v.keys("/foo<CR>:noh<CR>");
    expect(searchHighlights(host(v))).toEqual([]);
    v.keys("n");
    expect(searchHighlights(host(v))).toHaveLength(2);
    v.keys("<C-l>N");
    expect(searchHighlights(host(v))).toHaveLength(2);
  });

  it("run once with N cursors", () => {
    const v = harness("|foo\n|foo", { options: { hlsearch: true } });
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
    const v = harness("|foo\nbar foo", { options: { hlsearch: true } });
    const at = { lineNumber: 1, column: 1 };
    expect(showIncsearch(host(v), "foo", "/", at)).toEqual({
      lineNumber: 2,
      column: 5,
    });
    expect(v.view.highlights.get("incsearch")).toEqual([r(2, 5, 2, 8)]);
    expect(v.view.highlights.get("search")).toHaveLength(2);
    endIncsearch(host(v));
    expect(v.view.highlights.get("incsearch")).toEqual([]);
    const off = harness("|foo\nbar foo", { options: { incsearch: false } });
    expect(showIncsearch(host(off), "foo", "/", at)).toBeUndefined();
    expect(off.view.highlights.has("incsearch")).toBe(false);
  });
});

describe("'hlsearch' is drawn after every input", () => {
  const drawn = (v: Vim) => v.view.highlights.get("search") ?? [];

  it("after a search, n, an edit and :noh", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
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
    v.services?.options.set("hlsearch", true, v.buffer);
    v.keys("<F12>");
    expect(drawn(v)).toHaveLength(2);
    v.services?.options.set("hlsearch", false, v.buffer);
    v.keys("<F12>");
    expect(drawn(v)).toEqual([]);
  });

  it("only when what it shows changed", () => {
    const v = harness("|foo bar foo", { options: { hlsearch: true } });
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
    const v = harness("|foo\n|foo", { options: { hlsearch: true } });
    v.keys("/foo<CR>");
    expect(drawn(v)).toHaveLength(2);
  });
});
