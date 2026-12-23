import { describe, expect, it } from "vitest";
import { cameBack } from "./draft.js";

describe("words that come back to a field", () => {
  it("go ahead of what was typed since, the caret where it was in that", () => {
    const back = cameBack("送れなかった文", "続き", 1);
    expect(back.text).toBe("送れなかった文\n\n続き");
    expect(back.text.slice(back.caret)).toBe("き");
  });

  it("stand alone in a field with nothing typed, the caret at their end", () => {
    expect(cameBack("文", "", 0)).toEqual({ text: "文", caret: 1 });
  });
});
