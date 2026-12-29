import { describe, expect, it } from "vitest";
import { charterFor } from "../main/orchestrator/orchestratorCharter.js";
import { LOOSE_COMMITS, UNCOMMITTED } from "./closeInspection.js";
import { KIND_CARDS } from "./escalationKinds.js";
import {
  IRREVERSIBLE,
  IRREVERSIBLE_ACTS,
  IRREVERSIBLE_WORDS,
} from "./irreversibleActs.js";
import { grantMessage, permissionProblem } from "./orchestratorPermissions.js";
import { SCREENER_CRITERIA } from "./ruleCards.js";

describe("the acts that cannot be taken back", () => {
  it("are the same ones wherever they are told", () => {
    for (const text of [
      charterFor("fork", "devhub"),
      SCREENER_CRITERIA.toMaster.ja,
      KIND_CARDS.question.examples!.ja,
      grantMessage(["agent stop"])!,
    ])
      expect(text).toContain(IRREVERSIBLE.ja);
    expect(SCREENER_CRITERIA.toMaster.en).toContain(IRREVERSIBLE.en);
    expect(KIND_CARDS.question.examples!.en).toContain(IRREVERSIBLE.en);
  });

  it("are refused beforehand by every word that tells one", () => {
    for (const word of IRREVERSIBLE_WORDS)
      expect(permissionProblem(`thing ${word}`), word).toBeDefined();
    expect([...IRREVERSIBLE_WORDS].sort()).toEqual(
      [
        "delete",
        "deploy",
        "force",
        "merge",
        "publish",
        "push",
        "release",
        "remove",
        "rm",
        "send-external",
      ].sort(),
    );
  });

  it("leave out what an Agent does as a matter of course", () => {
    expect(IRREVERSIBLE_ACTS.merge.ja).toContain("共有ブランチへの");
    const { ja, en } = IRREVERSIBLE_ACTS.delete;
    expect(ja).toContain("作業が残っていないワークツリーを除く");
    expect(en).toContain("(not a worktree with no work left in it)");
  });

  it("have in them what a worktree with work left in it would lose", () => {
    const { ja, en } = IRREVERSIBLE_ACTS.delete;
    for (const lost of [UNCOMMITTED, LOOSE_COMMITS]) expect(ja).toContain(lost);
    expect(en).toContain("uncommitted changes, commits on no branch");
  });
});
