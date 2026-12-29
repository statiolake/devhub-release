import { expect, it } from "vitest";
import { linesSelected } from "./editorFileAt.js";

it("linesSelected selects from the first line's start to the last one's end", () => {
  expect(linesSelected(12, 20)).toEqual({
    line: 12,
    column: 1,
    end: { line: 20, column: Number.MAX_SAFE_INTEGER },
  });
});
