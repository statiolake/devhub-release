/**
 * The key rule in words (`secretRuleSentence`) is made from its table; the
 * README, which cannot call it, is held to it here.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PLAINTEXT_KEPT,
  SECRET_ARGUMENT_FLAGS,
  SECRET_VARIABLE_NAMES,
  isSecretVariableName,
  secretRuleSentence,
} from "./domain.js";

const README = fileURLToPath(new URL("../../../../README.md", import.meta.url));

describe("the key rule in words", () => {
  it("names every ending, every exception, every whole name and every flag of the table", () => {
    const sentence = secretRuleSentence();
    for (const [ending, before] of Object.entries(
      SECRET_VARIABLE_NAMES.endings,
    )) {
      expect(sentence).toContain(`_${ending}`);
      for (const word of before)
        expect(sentence).toContain(`${word}_${ending}`);
    }
    for (const name of SECRET_VARIABLE_NAMES.names)
      expect(sentence).toContain(name);
    for (const flag of SECRET_ARGUMENT_FLAGS) expect(sentence).toContain(flag);
    expect(sentence).toContain("camelCase");
  });

  it("says what the rule takes: a word alone, and any letter case", () => {
    const sentence = secretRuleSentence();
    expect(sentence).toContain("in any letter case");
    expect(sentence).toContain("one of those words alone");
    for (const ending of Object.keys(SECRET_VARIABLE_NAMES.endings)) {
      expect(isSecretVariableName(ending)).toBe(true);
      expect(isSecretVariableName(`openai_${ending.toLowerCase()}`)).toBe(true);
    }
  });

  it("is the README's, word for word, with the mark Settings shows", () => {
    // The README's settings example says it in `# ` comments, wrapped.
    const comments = readFileSync(README, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("# "))
      .map((line) => line.slice(2))
      .join(" ");
    expect(comments).toContain(secretRuleSentence());
    expect(comments).toContain(`"${PLAINTEXT_KEPT}"`);
  });
});
