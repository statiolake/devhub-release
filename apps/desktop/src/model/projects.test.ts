import { describe, expect, it } from "vitest";
import {
  cloneDirectoryName,
  cloneTarget,
  typedIn,
  type CloneLogin,
} from "./projects.js";

describe("the name a clone lands under", () => {
  it("is the last component, without .git", () => {
    expect(cloneDirectoryName("https://github.com/owner/repo.git")).toBe(
      "repo",
    );
    expect(cloneDirectoryName("https://github.com/owner/repo")).toBe("repo");
  });

  it("reads an scp-style remote, which has no scheme and a colon", () => {
    expect(cloneDirectoryName("git@github.com:owner/repo.git")).toBe("repo");
  });

  it("ignores trailing slashes and a query", () => {
    expect(cloneDirectoryName("https://example.com/owner/repo/")).toBe("repo");
    expect(cloneDirectoryName("https://example.com/o/repo.git?ref=x")).toBe(
      "repo",
    );
  });

  it("answers with nothing when there is no name to take", () => {
    expect(cloneDirectoryName("")).toBeUndefined();
    expect(cloneDirectoryName("   ")).toBeUndefined();
    expect(cloneDirectoryName("https://example.com/../")).toBeUndefined();
  });

  it("joins without doubling the separator", () => {
    expect(typedIn("/a/b", "repo")).toBe("/a/b/repo");
    expect(typedIn("/a/b/", "repo")).toBe("/a/b/repo");
  });

  it("leaves a name that is already a path alone", () => {
    expect(typedIn("/a/b", "/tmp/thing")).toBe("/tmp/thing");
    expect(typedIn("/a/b", "~/thing")).toBe("~/thing");
  });
});

describe("what a typed repository means", () => {
  const SIGNED_IN: CloneLogin = { kind: "login", login: "octocat" };

  it("takes a bare name as this person's own repository", () => {
    expect(cloneTarget("devhub", SIGNED_IN)).toEqual({
      kind: "clone",
      url: "https://github.com/octocat/devhub.git",
      name: "devhub",
    });
  });

  it("takes one slash as owner and repository on GitHub", () => {
    expect(cloneTarget("example/widget", SIGNED_IN)).toEqual({
      kind: "clone",
      url: "https://github.com/example/widget.git",
      name: "widget",
    });
    expect(cloneTarget("example/widget.git", SIGNED_IN)).toEqual({
      kind: "clone",
      url: "https://github.com/example/widget.git",
      name: "widget",
    });
  });

  it("clones a URL exactly as it was given", () => {
    for (const [url, name] of [
      ["https://gitlab.example/group/thing.git", "thing"],
      ["ssh://git@example.com:2222/owner/thing", "thing"],
      ["git@github.com:example/widget.git", "widget"],
    ] as const) {
      expect(cloneTarget(url, SIGNED_IN)).toEqual({ kind: "clone", url, name });
    }
  });

  it("says who it would have to be, rather than cloning nobody's repository", () => {
    const target = cloneTarget("devhub", {
      kind: "unknown",
      reason: "DevHub の PATH に `gh` がありません",
    });
    expect(target.kind).toBe("unreadable");
    expect(target.kind === "unreadable" && target.reason).toContain(
      "DevHub の PATH に `gh` がありません",
    );
    // What works with no `gh` at all.
    expect(target.kind === "unreadable" && target.reason).toContain(
      "owner/devhub",
    );
  });

  it("waits rather than guessing while the login is still being read", () => {
    expect(cloneTarget("devhub", { kind: "pending" }).kind).toBe("unreadable");
  });

  it("refuses what is neither a name nor a URL", () => {
    expect(cloneTarget("", SIGNED_IN).kind).toBe("unreadable");
    expect(cloneTarget("   ", SIGNED_IN).kind).toBe("unreadable");
    expect(cloneTarget("a/b/c", SIGNED_IN).kind).toBe("unreadable");
    expect(cloneTarget("../escape", SIGNED_IN).kind).toBe("unreadable");
  });
});
