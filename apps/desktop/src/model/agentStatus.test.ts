import { describe, expect, it } from "vitest";
import { agentAtPrompt, agentTurnDone } from "./agentStatus.js";

describe("whether stopping an Agent would interrupt anything", () => {
  it("counts only a read that says the Agent is at its prompt", () => {
    expect(agentTurnDone("idle")).toBe(true);
    for (const status of [
      "working",
      "background",
      "waiting",
      "error",
      "unknown",
    ] as const) {
      expect(agentTurnDone(status)).toBe(false);
    }
  });
});

describe("whether an Agent's prompt reads what is typed into it", () => {
  // An Agent whose turn is over with background tasks still working takes the
  // next message as an idle one does; nothing else is at the prompt.
  it("is idle or background, and nothing else", () => {
    expect(agentAtPrompt("idle")).toBe(true);
    expect(agentAtPrompt("background")).toBe(true);
    for (const status of ["working", "waiting", "error", "unknown"] as const) {
      expect(agentAtPrompt(status)).toBe(false);
    }
  });
});
