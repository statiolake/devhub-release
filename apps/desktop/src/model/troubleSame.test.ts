import { afterEach, describe, expect, it } from "vitest";
import { applyInjectedTexts } from "./injectedTexts.js";
import {
  SAME_BODY_CHARS,
  SAME_CANDIDATES,
  sameCandidates,
  sameCheckReport,
  samePrompt,
  sameVerdictOf,
} from "./troubleSame.js";

afterEach(() => applyInjectedTexts({}));

const open = [
  { id: 3, title: "--purpose を案内している", markdown: "憲章が廃止された" },
  { id: 7, title: "review-relay が送れない", markdown: "x".repeat(1_000) },
];

describe("the duplicate check of an agent's report (statiolake/project-items#343)", () => {
  it("asks with the new report and each open one's number, title and cut body, no secret", () => {
    const prompt = samePrompt(
      {
        title: "DevHub への要望: --purpose",
        markdown: `token=ghp_${"a".repeat(30)}`,
      },
      open,
    );
    expect(prompt).toContain("# DevHub への要望: --purpose");
    expect(prompt).toContain("## 3: --purpose を案内している");
    expect(prompt).toContain(
      `## 7: review-relay が送れない\n${"x".repeat(SAME_BODY_CHARS)}…`,
    );
    expect(prompt).toContain("ツールは使わないでください");
    expect(prompt).not.toContain("ghp_");
  });

  it("takes the person's own question by its name (trouble_same)", () => {
    applyInjectedTexts({ trouble_same: "{REPORT}|{OPEN}" });
    expect(samePrompt({ title: "t", markdown: "m" }, [open[0]!])).toBe(
      "# t\n\nm|## 3: --purpose を案内している\n憲章が廃止された",
    );
  });

  it("carries the newest open reports, oldest first", () => {
    const many = Array.from({ length: SAME_CANDIDATES + 5 }, (_, i) => ({
      id: SAME_CANDIDATES + 5 - i,
      title: "t",
      markdown: "m",
    }));
    const kept = sameCandidates(many).map((one) => one.id);
    expect(kept).toHaveLength(SAME_CANDIDATES);
    expect(kept[0]).toBe(6);
    expect(kept.at(-1)).toBe(SAME_CANDIDATES + 5);
  });

  it("reads NONE or one open report's number; anything else is no verdict", () => {
    expect(sameVerdictOf(" NONE ", open)).toEqual({ kind: "new" });
    expect(sameVerdictOf("none.", open)).toEqual({ kind: "new" });
    expect(sameVerdictOf("7", open)).toEqual({ kind: "same", id: 7 });
    expect(sameVerdictOf("trouble 3。", open)).toEqual({ kind: "same", id: 3 });
    for (const reply of ["", "4", "3, 7", "たぶん 3", "3 です"])
      expect(sameVerdictOf(reply, open)).toBeUndefined();
  });

  it("files a check that gave no verdict as DevHub's report, one per cause", () => {
    const made = sameCheckReport(
      { cause: "failed", message: "timeout" },
      { id: 12, title: "t" },
      0,
    );
    expect(made.key).toBe("trouble_same failed");
    expect(made.title).toContain("quick_text が失敗した");
    expect(made.markdown).toContain("trouble 12「t」");
    expect(made.markdown).toContain("理由: timeout");
  });
});
