import { describe, expect, it } from "vitest";
import {
  decodeRemovedWorktrees,
  REMOVED_WORKTREES_LIMIT,
  type RemovedWorktreeRecord,
  rememberRemovedWorktree,
  removedWorktreeAt,
  removedWorktreesOf,
} from "./removedWorktrees.js";

const named = {
  machine: "local",
  repository: "/work/app",
  path: "/work/named",
  branch: "feat/x",
};

describe("the worktrees DevHub removed", () => {
  it("remembers the newest first, one per folder on a machine, and forgets the oldest", () => {
    const again = { ...named, branch: "feat/y" };
    const remote = { ...named, machine: "ssh:box" };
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
      machine: "local",
      repository: "/work/app",
      path: "/work/bare",
    };
    const list = [named, detached, { ...named, machine: "ssh:box" }];
    expect(removedWorktreesOf(list, "local", "/work/app")).toEqual([
      { path: "/work/named", branch: "feat/x" },
      { path: "/work/bare" },
    ]);
    expect(removedWorktreesOf(list, "local", "/work/other")).toEqual([]);
    expect(removedWorktreeAt(list, "local", "/work/named")).toEqual(named);
    expect(removedWorktreeAt(list, "local", "/work/named/pkg")).toEqual(named);
    expect(removedWorktreeAt(list, "local", "/work/named2")).toBeUndefined();
    expect(removedWorktreeAt(list, "ssh:other", "/work/named")).toBeUndefined();
  });

  it("reads what state.json holds, leaving out what does not read", () => {
    expect(decodeRemovedWorktrees(undefined)).toEqual([]);
    expect(decodeRemovedWorktrees("x")).toEqual([]);
    expect(
      decodeRemovedWorktrees([
        named,
        { machine: "local", repository: "/work/app", path: "/work/bare" },
        { machine: "local", path: "/work/half" },
        { ...named, branch: 3 },
        null,
      ]),
    ).toEqual([
      named,
      { machine: "local", repository: "/work/app", path: "/work/bare" },
    ]);
  });
});
