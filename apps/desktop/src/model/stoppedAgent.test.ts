import { describe, expect, it } from "vitest";
import { obstacleSaid, type ResumeObstacle } from "./resumeObstacle.js";
import { resumeOffered, stoppedSaid } from "./stoppedAgent.js";

describe("a stopped Agent, said", () => {
  it("says whether its conversation can go on, in brief and in full", () => {
    expect(stoppedSaid("fix", { resumable: true })).toEqual({
      brief: "停止中 · 再開できる",
      sentence: "fix は停止中です。再開すると会話を続けられます。",
    });
    expect(stoppedSaid("fix", { resumable: false })).toEqual({
      brief: "停止中 · 続ける会話なし",
      sentence: "fix は停止中で、続けられる会話がありません。",
    });
  });

  it("says what is in the way, whatever else is known", () => {
    const obstacle: ResumeObstacle = { kind: "profile_gone", profile: "p" };
    const said = stoppedSaid("fix", { resumable: true, obstacle });
    expect(said.brief).toBe("停止中 · 再開できない");
    expect(said.sentence).toBe(
      `fix は停止中で、再開できません。${obstacleSaid(obstacle)}`,
    );
  });
});

describe("whether going on is offered", () => {
  it("is with a conversation, or something in the way the person can take away", () => {
    expect(resumeOffered({ resumable: true })).toBe(true);
    expect(resumeOffered({ resumable: false })).toBe(false);
    const blocked = (obstacle: ResumeObstacle) =>
      resumeOffered({ resumable: false, obstacle });
    expect(blocked({ kind: "profile_gone", profile: "work" })).toBe(true);
    expect(
      blocked({ kind: "clone_unknown", folder: "/src/app", clones: [] }),
    ).toBe(true);
    expect(
      blocked({
        kind: "clone_unknown",
        folder: "/src/app",
        clones: ["/a", "/b"],
      }),
    ).toBe(false);
    expect(
      blocked({ kind: "session_gone", cli: "Claude", folder: "/src/app" }),
    ).toBe(false);
  });
});
