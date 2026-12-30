import { describe, expect, it } from "vitest";
import { opRefusal } from "../main/secrets/sources/op.js";
import { answeredWith } from "../main/shell/githubHttp.js";
import { failureText } from "./failure.js";
import { programSaid, programWhy } from "./programSaid.js";
import { REDACTED } from "./secretShapes.js";

/** Not shaped as a real secret: a scan of this file would stop at one. */
const value = "a1".repeat(12);

describe("another's words, put into a sentence of DevHub's", () => {
  it.each([
    [`OPENAI_API_KEY: ${value}`, `OPENAI_API_KEY: ${REDACTED}`],
    [` GH_TOKEN=${value} is refused\n`, `GH_TOKEN=${REDACTED} is refused`],
    [`ghp_${value} is refused`, `${REDACTED} is refused`],
    ["nothing to hide", "nothing to hide"],
  ])("lose a value and keep its key's name: %s", (words, said) => {
    expect(programSaid(words)).toBe(said);
    expect(programSaid(said)).toBe(said);
  });

  it("are the line that says why, without a value", () => {
    expect(
      programWhy(`warning: x\nfatal: OPENAI_API_KEY: ${value}\nhint: y`),
    ).toBe(`fatal: OPENAI_API_KEY: ${REDACTED}`);
  });

  it("are without a value in what is thrown of them", () => {
    expect(
      opRefusal("op://a/b/c", "other", `API_KEY: ${value}`, 1).shown,
    ).toContain(`op: API_KEY: ${REDACTED}`);
    const refused = answeredWith(422, `token: ${value}`);
    expect(failureText(refused)).toContain(`token: ${REDACTED}`);
    expect(JSON.stringify(refused.wire)).not.toContain(value);
  });
});
