import { describe, expect, it } from "vitest";
import { settingValueRefusal } from "./declare.js";
import { SOURCE_KEYS, WORKSPACE_DEPTH_RULE } from "./sourceKeys.js";

describe("a source's depths", () => {
  it.each(["min_depth", "max_depth"] as const)(
    "%s is a whole number from 0 to 16, in the file as in the window",
    (key) => {
      for (const depth of [0, 16])
        expect(settingValueRefusal(SOURCE_KEYS[key], depth)).toBeUndefined();
      for (const depth of [-1, 1.5, 17])
        expect(settingValueRefusal(SOURCE_KEYS[key], depth)).toEqual({
          code: "invalid_workspace_depth",
          hint: "書けるのは 0 から 16 までの整数です。",
        });
    },
  );

  it("are said by the rule as the keys take them", () => {
    expect(WORKSPACE_DEPTH_RULE).toContain("0 から 16 までの整数");
  });
});
