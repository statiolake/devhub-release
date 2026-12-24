import { describe, expect, it } from "vitest";
import { cutTo, lineTo } from "./cutText.js";

describe("a cut text", () => {
  it.each([
    ["abcde", 5, "abcde"],
    ["abcdef", 5, "abcd…"],
    // By code point: an astral character is one, and never halved.
    ["😀😀😀", 3, "😀😀😀"],
    ["😀😀😀😀", 3, "😀😀…"],
    [`${"😀".repeat(9)}a`, 3, "😀😀…"],
  ])("%j in at most %i is %j", (text, most, said) => {
    expect(cutTo(text, most)).toBe(said);
  });

  it("is on one line", () => {
    expect(lineTo("  a\n\t b c ", 4)).toBe("a b…");
  });
});
