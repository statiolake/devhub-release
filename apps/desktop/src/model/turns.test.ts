import { describe, expect, it } from "vitest";
import { DROP_REASONS } from "./conversation.js";
import { droppedByBug } from "./turns.js";

describe("which dropped messages are DevHub's bug", () => {
  it("is a refused start and a message passed over, never someone's restart, rewind, resume or reload, nor a refused steer", () => {
    expect(DROP_REASONS.filter(droppedByBug)).toEqual([
      "start_refused",
      "passed_over",
    ]);
  });
});
