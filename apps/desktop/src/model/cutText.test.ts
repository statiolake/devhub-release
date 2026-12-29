import { describe, expect, it } from "vitest";
import {
  cutTo,
  endTo,
  headOf,
  lineTo,
  tailOf,
  withoutPunctuation,
} from "./cutText.js";

describe("a name typed in a sentence", () => {
  it.each([
    ["review。", "review"],
    ['alice"),', "alice"],
    ["」）", ""],
    ["v1.2", "v1.2"],
  ])("%j is %j without the punctuation after it", (word, name) => {
    expect(withoutPunctuation(word)).toBe(name);
  });
});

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

  it("is cut to a size without halving a character", () => {
    expect(headOf("a😀b", 2)).toBe("a");
    expect(headOf("a😀b", 3)).toBe("a😀");
    expect(headOf("a😀b", 4)).toBe("a😀b");
    expect(tailOf("a😀b", 2)).toBe("b");
    expect(tailOf("a😀b", 3)).toBe("😀b");
    expect(tailOf("a😀b", 4)).toBe("a😀b");
    expect(endTo("aa😀b", 3)).toBe("…b");
  });

  it("is on one line", () => {
    expect(lineTo("  a\n\t b c ", 4)).toBe("a b…");
  });
});
