import { describe, expect, it } from "vitest";
import {
  pageAnswer,
  pageExtent,
  pageRow,
  pageSpan,
  pageStale,
  type Page,
} from "./page";

const row = (text: string) => ({ gutter: "", text });
const rows = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => row(`${tag}${String(i)}`));

function page(over: Partial<Page> = {}): Page {
  return {
    topline: 100,
    textoff: 4,
    above: rows(20, "a"),
    below: rows(30, "b"),
    bof: false,
    eof: false,
    base: 0,
    ...over,
  };
}

describe("a window's page", () => {
  it("reaches its rows and a window of bars past them each way", () => {
    expect(pageExtent(page(), 0, 10)).toEqual({ above: 30, below: 30 });
  });

  it("is counted from Neovim's view as that moves, its rows staying where they are", () => {
    // Neovim scrolled 5 rows down since it was taken: 5 more above, 5 fewer below.
    expect(pageExtent(page(), 5, 10)).toEqual({ above: 35, below: 25 });
    // Row k of the page is row k - 5 of the view now: the same row.
    const p = page();
    expect(pageRow(p, 7)).toEqual(row("b7"));
    expect(pageRow(p, -1)).toEqual(row("a0"));
  });

  it("stops at the buffer's ends: its first row, its last at the window's top", () => {
    const p = page({ bof: true, eof: true });
    expect(pageExtent(p, 0, 10)).toEqual({ above: 20, below: 29 });
    expect(pageRow(p, 30)).toBe("blank");
    expect(pageRow(p, -21)).toBe("blank");
    expect(pageRow(page(), 30)).toBe("bar");
  });

  it("spans what it reaches from where it was taken", () => {
    expect(pageSpan(page(), 10)).toEqual({ from: -30, to: 40 });
  });

  it("is fetched again once Neovim's view went a window from it", () => {
    expect(pageStale(undefined, 0, 10)).toBe(true);
    expect(pageStale(page(), 9, 10)).toBe(false);
    expect(pageStale(page(), -10, 10)).toBe(true);
  });

  it("reads Neovim's answer, an empty Lua table a map", () => {
    expect(
      pageAnswer({
        topline: 1,
        textoff: 0,
        above: {},
        below: [["1", "x"]],
        bof: true,
        eof: false,
      }),
    ).toEqual({
      topline: 1,
      textoff: 0,
      above: [],
      below: [{ gutter: "1", text: "x" }],
      bof: true,
      eof: false,
    });
    expect(pageAnswer(null)).toBeUndefined();
  });
});
