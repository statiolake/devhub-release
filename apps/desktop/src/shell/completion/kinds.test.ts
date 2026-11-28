import { describe, expect, it } from "vitest";
import { familyOf, kindOf, markPath } from "./kinds";

describe("a completion kind", () => {
  it("is named by LSP's word, an icon before it, or Vim's letter", () => {
    expect(kindOf("Method")).toBe("Method");
    expect(kindOf("\u{f0295} function")).toBe("Function");
    expect(kindOf("v")).toBe("Variable");
    expect(kindOf("[snip]")).toBeUndefined();
  });

  it("is a mark by its family", () => {
    expect(familyOf("Method")).toBe("callable");
    expect(familyOf("Field")).toBe("member");
    expect(familyOf("EnumMember")).toBe("value");
    expect(markPath("value", 10).fill).toBe(true);
    expect(markPath("callable", 10)).toEqual({
      d: "M2 8.5L5 1.5L8 8.5",
      fill: false,
      stroke: 1,
    });
  });
});
