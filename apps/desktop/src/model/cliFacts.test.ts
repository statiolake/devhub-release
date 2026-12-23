import { describe, expect, it } from "vitest";
import { cliFacts } from "./cliFacts.js";

describe("what a CLI says of its work", () => {
  it("is Claude Code's alone, and nothing of a kind DevHub does not know", () => {
    expect(cliFacts("claude")).toEqual({
      saysBackgroundWork: true,
      saysPromptCache: true,
    });
    for (const kind of ["codex", "custom", "gone", "constructor", undefined])
      expect(cliFacts(kind)).toEqual({
        saysBackgroundWork: false,
        saysPromptCache: false,
      });
  });
});
