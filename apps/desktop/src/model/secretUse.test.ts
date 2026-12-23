/** What a secret is for, and what stops without it: words a person reads. */

import { describe, expect, it } from "vitest";
import {
  purposeWords,
  wordsOfUse,
  withoutWords,
  type SecretUse,
} from "./secretUse.js";

const USES: readonly SecretUse[] = [
  { kind: "claude-key", index: 0 },
  { kind: "claude-key", index: 1 },
  { kind: "profile", name: "Codex", variable: "OPENAI_API_KEY" },
  { kind: "agent", name: "codex-1", variable: "OPENAI_API_KEY" },
  { kind: "orchestrator", variable: "OPENAI_API_KEY" },
  { kind: "extension", repository: "example/tool", slot: "token" },
  { kind: "for-agents", name: "demo-password" },
  { kind: "ssh-key" },
  { kind: "ssh-passphrase", key: "~/.ssh/id_ed25519" },
];

describe("what a secret is for", () => {
  it("is said in words that tell every use apart, with what stops without it", () => {
    expect(new Set(USES.map(purposeWords)).size).toBe(USES.length);
    expect(new Set(USES.map((use) => wordsOfUse(use).place)).size).toBe(
      // Claude's keys are used at the one place.
      USES.length - 1,
    );
    for (const use of USES) {
      const [clause, ...more] = withoutWords([use]);
      // A clause: 「削除すると、」 goes before it, a full stop after.
      expect(clause).toMatch(/[^。]$/u);
      expect(more).toEqual([]);
    }
  });

  it("says the profiles that stop together, and nothing twice", () => {
    expect(
      withoutWords(
        ["Codex", "調査用", "Codex"].map((name) => ({
          kind: "profile",
          name,
          variable: "OPENAI_API_KEY",
        })),
      ),
    ).toEqual([
      "プロファイル「Codex」「調査用」のエージェントを始められません",
    ]);
  });
});
