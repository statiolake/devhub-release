import { describe, expect, it } from "vitest";
import {
  removedWorktrees,
  REMOVED_WORKTREES_LIMIT,
  type RemovedWorktreeRecord,
  rememberRemovedWorktree,
  removedWorktreeAt,
  removedWorktreesOf,
} from "./removedWorktrees.js";
import { THIS_MACHINE, machineOfHost } from "./machineId.js";

const named = {
  machine: THIS_MACHINE,
  repository: "/work/app",
  path: "/work/named",
  branch: "feat/x",
};

describe("the worktrees DevHub removed", () => {
  it("remembers the newest first, one per folder on a machine, and forgets the oldest", () => {
    const again = { ...named, branch: "feat/y" };
    const remote = { ...named, machine: machineOfHost("box") };
    const list = rememberRemovedWorktree(
      rememberRemovedWorktree([named], remote),
      again,
    );
    expect(list).toEqual([again, remote]);

    let many: RemovedWorktreeRecord[] = [];
    for (let index = 0; index <= REMOVED_WORKTREES_LIMIT; index++)
      many = rememberRemovedWorktree(many, {
        ...named,
        path: `/work/n${String(index)}`,
      });
    expect(many).toHaveLength(REMOVED_WORKTREES_LIMIT);
    expect(many.some((one) => one.path === "/work/n0")).toBe(false);
  });

  it("says which were a clone's, and whose a folder was, on that machine only", () => {
    const detached = {
      machine: THIS_MACHINE,
      repository: "/work/app",
      path: "/work/bare",
    };
    const list = [named, detached, { ...named, machine: machineOfHost("box") }];
    expect(removedWorktreesOf(list, THIS_MACHINE, "/work/app")).toEqual([
      { path: "/work/named", branch: "feat/x" },
      { path: "/work/bare" },
    ]);
    expect(removedWorktreesOf(list, THIS_MACHINE, "/work/other")).toEqual([]);
    expect(removedWorktreeAt(list, THIS_MACHINE, "/work/named")).toEqual(named);
    expect(removedWorktreeAt(list, THIS_MACHINE, "/work/named/pkg")).toEqual(
      named,
    );
    expect(
      removedWorktreeAt(list, THIS_MACHINE, "/work/named2"),
    ).toBeUndefined();
    expect(
      removedWorktreeAt(list, machineOfHost("other"), "/work/named"),
    ).toBeUndefined();
  });

  it("reads what state.json holds, leaving out what does not read", () => {
    expect(removedWorktrees("removed_worktrees", undefined)).toEqual([]);
    expect(removedWorktrees("removed_worktrees", "x")).toEqual([]);
    expect(
      removedWorktrees("removed_worktrees", [
        named,
        { machine: THIS_MACHINE, repository: "/work/app", path: "/work/bare" },
        { machine: THIS_MACHINE, path: "/work/half" },
        { ...named, branch: 3 },
        null,
      ]),
    ).toEqual([
      named,
      { machine: THIS_MACHINE, repository: "/work/app", path: "/work/bare" },
    ]);
  });
});
