/**
 * `CTRL-A` / `CTRL-X`. Ported from devhubVim's "CTRL-A / CTRL-X: decimal,
 * negative, hex, binary, leading zeros, counts" (visual `CTRL-A` and `g
 * CTRL-A` belong to the visual tasks).
 */

import { describe, expect, it } from "vitest";
import { vim } from "../testing/vim";

describe("CTRL-A and CTRL-X", () => {
  it("decimal, negative, counts", () => {
    vim("|x 9 y").keys("<C-a>").is("x 1|0 y");
    vim("|x -1").keys("<C-a>").is("x |0");
    vim("|x -3").keys("5<C-a>").is("x |2");
    vim("|x 10").keys("<C-x>").is("x |9");
    vim("|x 0").keys("<C-x>").is("x -|1");
    vim("|x 5").keys("3<C-x>").is("x |2");
    vim("foo|bar 12").keys("<C-a>").is("foobar 1|3");
    vim("x 1|2").keys("<C-a>").is("x 1|3");
  });

  it("hex, binary and leading zeros", () => {
    vim("|0x0f").keys("<C-a>").is("0x1|0");
    vim("|0xFF").keys("<C-a>").is("0x10|0");
    vim("|0x0F").keys("<C-a>").is("0x1|0");
    vim("|007").keys("<C-a>").is("00|8");
    vim("|0b101").keys("<C-a>").is("0b11|0");
    vim("|0b101").keys("<C-x>").is("0b10|0");
  });

  it("'nrformats' decides the formats", () => {
    vim("|0x0f", { options: { "editor.number_formats": "" } })
      .keys("<C-a>")
      .is("|1x0f");
    vim("|a", { options: { "editor.number_formats": "alpha" } })
      .keys("<C-a>")
      .is("|b");
  });

  it("fails without a number", () => {
    const v = vim("|a");
    expect(() => v.keys("<C-a>")).not.toThrow();
    v.is("|a");
  });

  it("repeats with .", () => {
    vim("|1 1").keys("<C-a>w.").is("2 |2");
    vim("|1 1").keys("3<C-a>w.").is("4 |4");
    vim("|1").keys("<C-x>..").is("-|2");
  });

  it("is one undo step", () => {
    vim("|1").keys("3<C-a>u").is("|1");
  });

  it("at every cursor", () => {
    vim("|1 2\n|x 7\n|y").keys("<C-a>").is("|2 2\nx |8\n|y");
    vim("|1\n|a 9").keys("2<C-x>").is("-|1\na |7");
  });

  it("two cursors on one number change it once", () => {
    vim("|1|2").keys("<C-a>").is("1|3");
  });
});
