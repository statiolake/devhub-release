import { describe, expect, it } from "vitest";
import { machineFile } from "../../model/workspaceFile";
import { listedPlace, listLine } from "./listLine";

describe("a result list's line", () => {
  it("is path:line:column:text, on one line", () => {
    const place = { file: machineFile("src/a.ts"), line: 2, column: 6 };
    expect(listLine(place, "let 日本 = 1;\r\n")).toBe(
      "src/a.ts:2:6:let 日本 = 1;",
    );
    expect(listLine(place, "one\n  two\n")).toBe("src/a.ts:2:6:one two");
  });

  it.each([
    ["the line itself", "let 日本 = 😀x;"],
    ["a message in full-width characters", "エラー: 名前が見つかりません"],
    ["nothing, for a file that is not open", ""],
    ["a text shorter than the column", "x"],
    ["a text with places of its own", "see b.ts:1:2: there"],
  ])(
    "goes to the column it was written with, whatever its text: %s",
    (_, text) => {
      const place = { file: machineFile("src/a.ts"), line: 3, column: 12 };
      expect(listedPlace(listLine(place, text))).toEqual(place);
    },
  );

  it("keeps the side a container's file is on, in the name `:e` takes", () => {
    const place = {
      file: { on: "toolchain", path: "/usr/lib/a.rs" },
      line: 3,
      column: 1,
    } as const;
    expect(listLine(place, "x")).toBe("container:/usr/lib/a.rs:3:1:x");
    expect(listedPlace(listLine(place, "x"))).toEqual(place);
  });

  it("keeps a path with a colon", () => {
    const place = { file: machineFile("b:c.md"), line: 10, column: 1 };
    expect(listedPlace(listLine(place, "x"))).toEqual(place);
  });

  it("is no place where there is none", () => {
    expect(listedPlace("no match here")).toBeUndefined();
  });
});
