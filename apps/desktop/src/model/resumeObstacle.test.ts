/**
 * What stands in the way of a resume, and how it is said: the one check a
 * task's pill and the resume itself both read. A removed worktree whose
 * branch is gone is not one: it is made again (`sessionWorktree.ts`).
 */

import { describe, expect, it } from "vitest";
import { obstacleSaid } from "./resumeObstacle.js";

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
      "Claude にこのセッションの記録が残っていないため（/work/widget_topic）、会話を続けられません。新しいエージェントで始めてください。",
    );
  });
});

describe("a record that keeps no folder or profile", () => {
  it("says the place is not recorded, in the person's words, and what to do", () => {
    expect(obstacleSaid({ kind: "place_unknown", agent: "修正" })).toBe(
      "「修正」はどのフォルダとプロファイルで動いていたかが記録されていないため、会話を続けられません。新しいエージェントで始めてください。",
    );
  });
});
