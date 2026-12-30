import { describe, expect, it } from "vitest";
import { badgeText } from "./pageBadge.js";

describe("an extension's badge", () => {
  it("as a number is a count: none under one, 99+ over 99, never a fraction", () => {
    expect([1, 2.7, 99, 100, 1e30, Infinity].map(badgeText)).toEqual([
      "1",
      "2",
      "99",
      "99+",
      "99+",
      "99+",
    ]);
    for (const none of [0, 0.5, -3, -Infinity, NaN])
      expect(badgeText(none)).toBeUndefined();
  });

  it("as a text is one line of at most 8 characters, and none when blank", () => {
    expect(badgeText("beta")).toBe("beta");
    expect(badgeText(" a\n b ")).toBe("a b");
    expect(badgeText("12345678")).toBe("12345678");
    expect(badgeText("123456789")).toBe("1234567…");
    expect(badgeText("0")).toBe("0");
    expect(badgeText(" \n ")).toBeUndefined();
  });
});
