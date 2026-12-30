/**
 * The key rule in words is made from its table, and docs/secrets.md, which says
 * it in English, is held to the same table.
 */

import { describe, expect, it } from "vitest";
import { under } from "./documents.testKit.js";
import {
  PLAINTEXT_KEPT,
  SECRET_ARGUMENT_FLAGS,
  SECRET_VARIABLE_NAMES,
  isSecretVariableName,
  secretRuleSentence,
} from "./profileSecrets.js";

describe("the key rule in words", () => {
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

  it("is docs/secrets.md's, every word of the table, with the mark Settings shows", () => {
    const said = under("docs/secrets.md", "### A key in plain text");
    for (const word of words) expect(said).toContain(`\`${word}\``);
    expect(said).toContain(`\`${PLAINTEXT_KEPT}\``);
  });
});
