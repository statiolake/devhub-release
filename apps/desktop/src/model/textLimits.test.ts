import { describe, expect, it } from "vitest";
import { agentNameProblem, AGENT_NAME_MAX } from "./agentName.js";
import { textLength } from "./textLimits.js";

describe("the length of a text", () => {
  it("is its characters, one outside the basic plane one of them", () => {
    expect(textLength("a😀あ")).toBe(3);
    expect(agentNameProblem("😀".repeat(AGENT_NAME_MAX))).toBeUndefined();
    expect(agentNameProblem("😀".repeat(AGENT_NAME_MAX + 1))).toBe("long");
  });
});
