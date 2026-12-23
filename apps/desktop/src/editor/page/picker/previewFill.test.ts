/*
 * A file's preview reaches the picker's edge: the aside that holds it keeps
 * no room for a scroll bar of its own, which the editor's ground (not the
 * picker's) would show as a stripe down its side.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("the picker's preview", () => {
  it("fills its aside to the edge, with no room kept for a bar", () => {
    const sheet = readFileSync(join(__dirname, "picker.css"), "utf8");
    const rule =
      /\.picker-aside:has\(> \.devhub-picker-preview\) \{([^}]*)\}/u.exec(
        sheet,
      )?.[1];
    expect(rule).toMatch(/overflow: hidden;/u);
    expect(rule).toMatch(/scrollbar-gutter: auto;/u);
  });
});
