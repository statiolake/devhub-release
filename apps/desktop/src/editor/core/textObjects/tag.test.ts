import { describe, expect, it } from "vitest";
import { vim } from "../vim.testKit";

function check(from: string, keys: string, to: string): void {
  vim(from).keys(keys).is(to);
}

describe("tag objects", () => {
  it("dit and dat", () => {
    check("<a>f|oo</a>", "dit", "<a>|</a>");
    check("<a>f|oo</a>", "dat", "|");
    check("x <b>f|oo</b> y", "dit", "x <b>|</b> y");
    check("x <b>f|oo</b> y", "dat", "x | y");
  });

  it("a cursor on a tag belongs to its element", () => {
    check("<a>x<b|>foo</b>y</a>", "dit", "<a>x<b>|</b>y</a>");
    check("<a>x<b>foo</|b>y</a>", "dat", "<a>x|y</a>");
    check("<|a>foo</a>", "dit", "<a>|</a>");
    check("<a>foo</a|>", "dit", "<a>|</a>");
  });

  it("nests, matches names without regard to case", () => {
    check("<a><a>f|oo</a>bar</a>", "dit", "<a><a>|</a>bar</a>");
    check("<a><a>f|oo</a>bar</a>", "dat", "<a>|bar</a>");
    check("<DIV>f|oo</div>", "dit", "<DIV>|</div>");
    check("<a>1<b>2<c>|3</c></b></a>", "d2it", "<a>1<b>|</b></a>");
    check("<a>1<b>2<c>|3</c></b></a>", "d3at", "|");
  });

  it("with attributes, over lines, skipping what is not a tag", () => {
    check('<a href="x" id=1>f|oo</a>', "dit", '<a href="x" id=1>|</a>');
    check("<div>\n  fo|o\n</div>", "dit", "<div>|</div>");
    check("<p>a<br/>b<br>c|d</p>", "dit", "<p>|</p>");
    check("<p>a < b|</p>", "dit", "<p>|</p>");
    check("<a>f|oo</a><b>bar</b>", "dit", "<a>|</a><b>bar</b>");
  });

  it("fails without an element, past the count, and on an unmatched tag", () => {
    const v = vim("fo|o <b>x</b>");
    v.keys("dit").is("fo|o <b>x</b>");
    expect(v.engine.lastFailed).toBe(true);
    check("<a>f|oo</a>", "d2it", "<a>f|oo</a>");
    check("<a>f|oo", "dit", "<a>f|oo");
    check("f|oo</a>", "dit", "f|oo</a>");
  });

  it("cit, yit", () => {
    check("<a>f|oo</a>", "citX<Esc>", "<a>|X</a>");
    check("<a>f|oo</a>", "yitP", "<a>fo|ofoo</a>");
  });

  it("an empty element", () => {
    check("<a>|</a>", "citx<Esc>", "<a>|x</a>");
  });

  it("visual: selects and grows", () => {
    // The tests start in visual mode with one character.
    check("<a>[f]oo</a>", "it", "<a>[fo|o]</a>");
    check("<a>[f]oo</a>", "at", "[<a>foo</a|>]");
    check("<a><b>[f]oo</b></a>", "it", "<a><b>[fo|o]</b></a>");
    check("<a><b>[f]oo</b></a>", "itit", "<a>[<b>foo</b|>]</a>");
    check("<a><b>[f]oo</b></a>", "ititit", "[<a><b>foo</b></a|>]");
    check("<a><b>[f]oo</b></a>", "atat", "[<a><b>foo</b></a|>]");
    check("<a><b>[f]oo</b></a>", "2it", "<a>[<b>foo</b|>]</a>");
    check("<a><b>[|fo]o</b></a>", "it", "<a><b>[fo|o]</b></a>");
  });

  it("every cursor takes its own element", () => {
    check("<a>f|oo</a>\n<b>b‖ar</b>", "dit", "<a>|</a>\n<b>‖</b>");
    check("<a>f|oo</a>\n<b>b‖ar</b>", "dat", "|\n‖");
    check("<a>[f]oo</a>\n<b>[b]ar</b>", "it", "<a>[fo‖o]</a>\n<b>[ba|r]</b>");
  });

  it("a full-width space is part of the tag's name", () => {
    check("<a\u3000b>f|oo</a>", "dit", "<a\u3000b>f|oo</a>");
    check("<a\tb>f|oo</a>", "dit", "<a\tb>|</a>");
  });
});
