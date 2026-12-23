import { describe, expect, it } from "vitest";
import { menuPath, settingsPath } from "./menuPath.js";

describe("a menu path in running text", () => {
  it("reads as its steps, ▸ between them", () => {
    expect(settingsPath("Extensions").replaceAll("⁠", "")).toBe(
      "設定 ▸ 拡張機能",
    );
  });

  it("leaves no place to break a line: a joiner between characters, no-break spaces at ▸", () => {
    const path = menuPath("設定", "拡張機能");
    expect(path).toBe("設⁠定 ▸ 拡⁠張⁠機⁠能");
    expect(path).not.toMatch(/ /u);
  });
});
