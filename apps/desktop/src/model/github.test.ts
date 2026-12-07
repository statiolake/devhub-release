import { describe, expect, it } from "vitest";
import {
  wipBranchForIssue,
  gitHubItemUrl,
  branchIssueMark,
  branchNamesIssue,
  issueFromBranch,
  issueUrl,
  linkNamesItem,
  parseGitHubItemUrl,
  parseGitHubRepositoryUrl,
  parseIssueUrl,
} from "./github.js";

describe("an Issue or pull request URL", () => {
  it("reads which of the two a URL names", () => {
    expect(
      parseGitHubItemUrl("https://github.com/example/widget/issues/128"),
    ).toEqual({
      owner: "example",
      repository: "widget",
      number: 128,
      kind: "issue",
    });
    // The same number, a different thing. GitHub numbers them together, so the
    // path is the only evidence there is.
    expect(
      parseGitHubItemUrl("https://github.com/example/widget/pull/128"),
    ).toEqual({
      owner: "example",
      repository: "widget",
      number: 128,
      kind: "pull",
    });
  });

  it("is not read as an Issue when it is a pull request", () => {
    // What the poller and the sidebar read: both ask Issue questions of what
    // they get, and a pull request would be the wrong answer to all of them.
    expect(
      parseIssueUrl("https://github.com/example/widget/pull/128"),
    ).toBeUndefined();
  });

  it("writes back the URL it came from", () => {
    for (const url of [
      "https://github.com/example/widget/issues/128",
      "https://github.com/example/widget/pull/128",
    ]) {
      const item = parseGitHubItemUrl(url);
      expect(item && gitHubItemUrl(item)).toBe(url);
    }
  });
});

describe("an Issue URL", () => {
  it("is read as owner, repository and number", () => {
    expect(
      parseIssueUrl("https://github.com/example/widget/issues/128"),
    ).toEqual({ owner: "example", repository: "widget", number: 128 });
  });

  it("survives what a browser adds to it", () => {
    expect(
      parseIssueUrl(
        "  https://github.com/example/widget/issues/128#issuecomment-9  ",
      ),
    ).toEqual({ owner: "example", repository: "widget", number: 128 });
  });

  it("is not a pull request URL", () => {
    // They share a numbering, and a person who pasted a PR meant to work on
    // something that already has a branch. Starting a second one silently is
    // the failure this refusal exists to prevent.
    expect(
      parseIssueUrl("https://github.com/example/widget/pull/128"),
    ).toBeUndefined();
  });

  it("is not some other host wearing the same path", () => {
    expect(
      parseIssueUrl("https://github.example.com/example/widget/issues/128"),
    ).toBeUndefined();
  });

  it("round-trips through the reference DevHub keeps", () => {
    const url = "https://github.com/example/widget/issues/128";
    const parsed = parseIssueUrl(url);
    expect(parsed && issueUrl(parsed)).toBe(url);
  });
});

describe("the branch naming convention", () => {
  it("starts an Issue on a branch that says the work is not named yet", () => {
    // And that DevHub's own branch is recognised by DevHub's own convention,
    // so the workspace is linked to the Issue from the first second.
    expect(wipBranchForIssue(128)).toBe("feature/128-wip");
    expect(issueFromBranch(wipBranchForIssue(128))).toEqual({ number: 128 });
  });

  it("recognises an Issue in a branch made outside DevHub", () => {
    expect(issueFromBranch("feature/128-tidy-the-picker")).toEqual({
      number: 128,
    });
    expect(issueFromBranch("fix/9-crash")).toEqual({ number: 9 });
  });

  it("reads a prefix that is several segments deep", () => {
    expect(issueFromBranch("alice/fix/128-crash")).toEqual({ number: 128 });
    expect(issueFromBranch("team/alice/feature/9-thing")).toEqual({
      number: 9,
    });
  });

  it("reads a prefix that is several segments deep with the number written as an Issue", () => {
    // Reported as not linking, and it does: every part of this name is read
    // here. What was wrong was somewhere else — see the note on
    // `RepositoryStatusWatcher`.
    expect(issueFromBranch("step/feature/#1234-issue-body")).toEqual({
      number: 1234,
    });
  });

  it("reads the number whether or not it is written as an Issue", () => {
    expect(issueFromBranch("feature/#128-tidy-the-picker")).toEqual({
      number: 128,
    });
    expect(issueFromBranch("alice/fix/#9-crash")).toEqual({ number: 9 });
  });

  it("reads a name that starts at the slash", () => {
    expect(issueFromBranch("/128-tidy")).toEqual({ number: 128 });
    expect(issueFromBranch("/#128-tidy")).toEqual({ number: 128 });
  });

  it("reads `#` wherever a person put it", () => {
    // `#` means an Issue in a branch name and means nothing else, so the sigil
    // is the whole of the evidence. These are the names the report was about:
    // a branch that names its Issue as plainly as a branch can, which the old
    // pattern read as naming none because the sigil was optional decoration on
    // a shape the *ambiguous* form needs.
    expect(issueFromBranch("feature/#1234")).toEqual({ number: 1234 });
    expect(issueFromBranch("step/feature/#1234")).toEqual({ number: 1234 });
    expect(issueFromBranch("feature/fix-#1234-crash")).toEqual({
      number: 1234,
    });
    expect(issueFromBranch("#1234")).toEqual({ number: 1234 });
  });

  it("does not read a bare number that is not the convention", () => {
    // A bare number is usually not an Issue, so it still has to look like the
    // name DevHub would have made: first in its segment, and a dash after it.
    expect(issueFromBranch("feature/tidy-128")).toBeUndefined();
    expect(issueFromBranch("128-tidy")).toBeUndefined();
    expect(issueFromBranch("feature/128")).toBeUndefined();
    expect(issueFromBranch("v2-rewrite")).toBeUndefined();
    expect(issueFromBranch("release/2024")).toBeUndefined();
  });
});

describe("a branch for an Issue of another repository", () => {
  const TRACKER = {
    owner: "statiolake",
    repository: "project-items",
    number: 111,
  } as const;
  const CODE = { owner: "statiolake", repository: "devhub" } as const;

  it("reads the repository the branch names, as GitHub writes it", () => {
    // In a clone of statiolake/devhub, `feature/111-project-items-…` was read
    // as statiolake/devhub#111: whose Issue it was could not be read at all.
    const branch = `feature/${branchIssueMark(TRACKER)}-naming`;
    expect(branch).toBe("feature/statiolake/project-items#111-naming");
    expect(issueFromBranch(branch)).toEqual({
      number: 111,
      in: { owner: "statiolake", repository: "project-items" },
    });
    expect(issueFromBranch("statiolake/project-items#111")).toEqual({
      number: 111,
      in: { owner: "statiolake", repository: "project-items" },
    });
    expect(issueFromBranch("alice/acme/my.repo_2#7-x")).toEqual({
      number: 7,
      in: { owner: "acme", repository: "my.repo_2" },
    });
  });

  it("does not take the text before a `-#` for a repository", () => {
    expect(issueFromBranch("feature/fix-#1234-crash")).toEqual({
      number: 1234,
    });
    expect(issueFromBranch("alice/fix/#9-crash")).toEqual({ number: 9 });
  });

  it("names an Issue only in the repository it is numbered in", () => {
    const tracker = `feature/${branchIssueMark(TRACKER)}-naming`;
    expect(branchNamesIssue(tracker, TRACKER, CODE)).toBe(true);
    // The code repository's own #111 is another Issue.
    expect(branchNamesIssue(tracker, { ...CODE, number: 111 }, CODE)).toBe(
      false,
    );
    // A bare number is the checkout's own.
    expect(
      branchNamesIssue("feature/111-naming", { ...CODE, number: 111 }, CODE),
    ).toBe(true);
    expect(branchNamesIssue("feature/111-naming", TRACKER, CODE)).toBe(false);
    // Owner and repository compare as GitHub's, without case.
    expect(
      branchNamesIssue("feature/Statiolake/Project-Items#111", TRACKER, CODE),
    ).toBe(true);
  });
});

describe("a repository URL", () => {
  it("names the repository, with or without a trailing / or .git", () => {
    for (const url of [
      "https://github.com/acme/app",
      "https://github.com/acme/app/",
      "https://github.com/acme/app.git",
      " http://www.github.com/acme/app ",
    ])
      expect(parseGitHubRepositoryUrl(url)).toEqual({
        owner: "acme",
        repository: "app",
      });
  });

  it("is nothing else: a path, an Issue, another host, a bare owner/name", () => {
    for (const url of [
      "~/src/app",
      "/src/app",
      "acme/app",
      "https://github.com/acme/app/issues/1",
      "https://gitlab.com/acme/app",
      "https://github.com/acme",
      "git@github.com:acme/app.git",
    ])
      expect(parseGitHubRepositoryUrl(url)).toBeUndefined();
  });
});

describe("an agent's link naming an item", () => {
  const item = { owner: "Example", repository: "Widget", number: 97 };

  it("matches the same number in the same repository, whichever URL kind", () => {
    expect(
      linkNamesItem("https://github.com/example/widget/issues/97", item),
    ).toBe(true);
    expect(
      linkNamesItem("https://github.com/Example/Widget/pull/97", item),
    ).toBe(true);
  });

  it("does not match another number, another repository, or no link", () => {
    expect(
      linkNamesItem("https://github.com/Example/Widget/issues/98", item),
    ).toBe(false);
    expect(
      linkNamesItem("https://github.com/Example/Other/issues/97", item),
    ).toBe(false);
    expect(linkNamesItem(undefined, item)).toBe(false);
    expect(linkNamesItem("not a url", item)).toBe(false);
  });
});
