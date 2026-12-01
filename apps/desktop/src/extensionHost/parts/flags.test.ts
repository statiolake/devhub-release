import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitReadPaths, outermost, permissionArguments } from "./flags.js";

describe("a part's seat belt", () => {
  it("is Node's permission flags, one per path, never --allow-net", () => {
    expect(
      permissionArguments(
        {
          fs: {
            read: ["${root}", "${extension}/data"],
            write: ["${root}/target"],
          },
          exec: ["cargo"],
          worker: true,
          net: true,
        },
        { extension: "/ext", root: "/work,a", hostProgram: "/host", git: [] },
      ),
    ).toEqual([
      "--permission",
      "--allow-fs-read=/ext",
      "--allow-fs-read=/host",
      "--allow-fs-read=/work,a",
      "--allow-fs-write=/work,a/target",
      "--allow-child-process",
      "--allow-worker",
    ]);
    expect(
      permissionArguments(
        { fs: { read: [], write: [] }, exec: [], worker: false, net: false },
        { extension: "/ext", root: "/work", hostProgram: "/ext", git: [] },
      ),
    ).toEqual(["--permission", "--allow-fs-read=/ext"]);
  });

  it("grants ${git} as the folder's git directories", () => {
    expect(
      permissionArguments(
        {
          fs: { read: ["${root}", "${git}"], write: [] },
          exec: [],
          worker: false,
          net: false,
        },
        {
          extension: "/ext",
          root: "/wt",
          hostProgram: "/ext",
          git: ["/wt/.git", "/main/.git/worktrees/wt", "/main/.git"],
        },
      ),
    ).toEqual([
      "--permission",
      "--allow-fs-read=/ext",
      "--allow-fs-read=/wt",
      "--allow-fs-read=/main/.git",
    ]);
  });

  it("grants no path inside another, which Node would deny the outer one for", () => {
    expect(
      outermost(["/a/.git/x", "/a/.git", "/a/.gitx", "/b/", "/b/c", "/a/.git"]),
    ).toEqual(["/a/.git", "/a/.gitx", "/b/"]);
  });
});

describe("gitReadPaths", () => {
  it("finds a checkout's .git, and a linked worktree's common directory", () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), "devhub-git-")));
    try {
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, stdio: "ignore" });
      const main = join(scratch, "main");
      mkdirSync(join(main, "src"), { recursive: true });
      git(main, "init", "-q", "-b", "main");
      git(
        main,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "one",
      );
      git(main, "worktree", "add", "-q", join(scratch, "linked"));
      expect(gitReadPaths(main)).toEqual([join(main, ".git")]);
      // A folder inside the checkout: the .git above it.
      expect(gitReadPaths(join(main, "src"))).toEqual([join(main, ".git")]);
      expect(gitReadPaths(join(scratch, "linked"))).toEqual([
        join(scratch, "linked", ".git"),
        join(main, ".git", "worktrees", "linked"),
        join(main, ".git"),
      ]);
      expect(gitReadPaths(scratch)).toEqual([]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
