/**
 * The key rule in words (`secretRuleSentence`) is made from its table; the
 * README, which says it in English, is held to the same table here.
 */

import { describe, expect, it } from "vitest";
import { textAt } from "./documents.testKit.js";
import {
  PLAINTEXT_KEPT,
  SECRET_ARGUMENT_FLAGS,
  SECRET_VARIABLE_NAMES,
  isSecretVariableName,
  secretRuleSentence,
} from "./profileSecrets.js";

describe("the key rule in words", () => {
  /** Each word of the table, as a sentence names it. */
  const words = [
    ...Object.entries(SECRET_VARIABLE_NAMES.endings).flatMap(
      ([ending, before]) => [
        `_${ending}`,
        ...before.map((word) => `${word}_${ending}`),
      ],
    ),
    ...SECRET_VARIABLE_NAMES.names,
    ...SECRET_ARGUMENT_FLAGS,
  ];

  it("names every ending, every exception, every whole name and every flag of the table", () => {
    const sentence = secretRuleSentence();
    for (const word of words) expect(sentence).toContain(word);
    expect(sentence).toContain("camelCase");
  });

  it("says what the rule takes: a word alone, and any letter case", () => {
    const sentence = secretRuleSentence();
    expect(sentence).toContain("大文字と小文字は区別しません");
    expect(sentence).toContain("その語だけのもの（KEY など）");
    for (const ending of Object.keys(SECRET_VARIABLE_NAMES.endings)) {
      expect(isSecretVariableName(ending)).toBe(true);
      expect(isSecretVariableName(`openai_${ending.toLowerCase()}`)).toBe(true);
    }
  });

  it("is the README's, every word of the table, with the mark Settings shows", () => {
    // The README's settings example says it in `# ` comments, wrapped.
    const comments = textAt("README.md")
      .split("\n")
      .filter((line) => line.startsWith("# "))
      .map((line) => line.slice(2))
      .join(" ");
    for (const word of words) expect(comments).toContain(word);
    expect(comments).toContain(`"${PLAINTEXT_KEPT}"`);
  });
});
