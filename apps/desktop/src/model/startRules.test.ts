import { describe, expect, it } from "vitest";

import {
  leaderStarts,
  memberProfileProblem,
  startProfileProblem,
  unnamed,
} from "./startRules.js";

const GUI = { presentation: "gui" } as const;
const TERMINAL = { presentation: "tui" } as const;
const BARE = { ...GUI, bare: true } as const;
const LIMITED = { ...GUI, limited: "5-hour" } as const;

describe("the profile a start may run on", () => {
  it("is for a member one that is not bare, has a GUI and is not at its limit", () => {
    expect(memberProfileProblem(GUI)).toBeUndefined();
    expect(memberProfileProblem(BARE)).toEqual({ kind: "bare" });
    expect(memberProfileProblem(TERMINAL)).toEqual({ kind: "no_gui" });
    expect(memberProfileProblem(LIMITED)).toEqual({
      kind: "limited",
      limited: "5-hour",
    });
    expect([GUI, BARE, LIMITED, TERMINAL].map(leaderStarts)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("is held to all of it from the leader's side, and of the person's only for a task, to not being bare", () => {
    const kinds = (side: "leader" | "person", forTask: boolean) =>
      [GUI, BARE, TERMINAL, LIMITED].map(
        (one) => startProfileProblem<string>(one, side, forTask)?.kind,
      );
    const all = [undefined, "bare", "no_gui", "limited"];
    expect(kinds("leader", true)).toEqual(all);
    expect(kinds("leader", false)).toEqual(all);
    expect(kinds("person", true)).toEqual([
      undefined,
      "bare",
      undefined,
      undefined,
    ]);
    expect(kinds("person", false)).toEqual(all.map(() => undefined));
  });
});

describe("what a start must name", () => {
  it("is what it makes, from the leader's side alone", () => {
    const makes = { agent: true, branch: true, worktree: true };
    expect(unnamed("leader", makes, {})).toEqual([
      "branch",
      "worktree",
      "agent",
    ]);
    expect(unnamed("leader", makes, { branch: "b", agent: "a" })).toEqual([
      "worktree",
    ]);
    expect(unnamed("leader", { worktree: false }, {})).toEqual([]);
    expect(unnamed("person", makes, {})).toEqual([]);
  });
});
