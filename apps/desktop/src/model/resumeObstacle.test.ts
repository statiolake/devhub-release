/**
 * What stands in the way of a resume, and how it is said: the one check a
 * listing's row and the resume itself both read.
 */

import { describe, expect, it } from "vitest";
import { lostWorktree, obstacleSaid, worktreeLost } from "./resumeObstacle.js";

describe("a removed worktree", () => {
  const branches = new Set(["main", "topic"]);

  it("can be made again while its branch is there", () => {
    expect(worktreeLost("topic", branches)).toBeUndefined();
  });

  it("cannot once its branch is gone, or when the session recorded none", () => {
    expect(worktreeLost("old", branches)).toBe("branch_gone");
    expect(worktreeLost(undefined, branches)).toBe("branch_unrecorded");
  });

  it("says which worktree and which branch, in the person's words", () => {
    expect(
      obstacleSaid(
        lostWorktree("branch_gone", {
          root: "/work/widget_old/",
          branch: "old",
        }),
      ),
    ).toBe(
      "ワークツリー widget_old は削除済みで、ブランチ old ももうないため、作り直せません。",
    );
    expect(
      obstacleSaid(
        lostWorktree("branch_unrecorded", { root: "/work/widget_x" }),
      ),
    ).toBe(
      "ワークツリー widget_x は削除済みで、セッションがどのブランチにいたかの記録がないため、作り直せません。",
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
      "Claude はこのセッションの記録をもう持っていません（/work/widget_topic）。",
    );
  });
});
