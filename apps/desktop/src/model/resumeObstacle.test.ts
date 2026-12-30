import { describe, expect, it } from "vitest";
import { anAgentId, anAgentProfileId, aSessionId } from "./ids.testKit.js";
import { THIS_MACHINE } from "./machineId.js";
import { obstacleSaid, recordedRun } from "./resumeObstacle.js";

describe("a removed worktree", () => {
  it("is in the way only when no one clone would make it again", () => {
    expect(
      obstacleSaid({
        kind: "clone_unknown",
        folder: "/work/widget_old/",
        clones: [],
      }),
    ).toBe(
      "ワークツリー widget_old は削除済みで、作り直す元のリポジトリが見つかりません。元のリポジトリをワークスペースとして開くと再開できます。",
    );
  });
});

describe("a session its CLI no longer keeps", () => {
  it("says whose record is gone and where it ran", () => {
    expect(
      obstacleSaid({
        kind: "session_gone",
        cli: "Claude",
        folder: "/work/widget_topic",
      }),
    ).toBe(
      "Claude にこのセッションの記録が残っていないため（/work/widget_topic）、会話を続けられません。新しいエージェントを始めてください。",
    );
  });
});

describe("a record that keeps a folder and no machine", () => {
  it("ran on this computer, as every other reader of its place has it", () => {
    expect(
      recordedRun({
        agentId: anAgentId("a1"),
        name: "修正",
        kind: "claude",
        profileId: anAgentProfileId("claude"),
        folder: "/work/widget",
        sessions: [aSessionId("s1")],
        boundAt: 0,
      }),
    ).toMatchObject({
      kind: "ok",
      value: { folder: "/work/widget", machine: THIS_MACHINE },
    });
  });
});

describe("a record that keeps no folder or profile", () => {
  it("says the place is not recorded, in the person's words, and what to do", () => {
    expect(obstacleSaid({ kind: "place_unknown", agent: "修正" })).toBe(
      "「修正」はどのフォルダとプロファイルで動いていたかが記録されていないため、会話を続けられません。新しいエージェントを始めてください。",
    );
  });
});
