import { describe, expect, it } from "vitest";
import {
  wipBranchForIssue,
  gitHubItemUrl,
  issueName,
  branchNamesIssue,
  issueFromBranch,
  issueUrl,
  parseGitHubItemUrl,
  parseGitHubRepositoryUrl,
  parseIssueUrl,
  itemId,
  linkedItem,
  itemsById,
  linkId,
  linkName,
  parseIssueName,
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
    owner: "acme",
    repository: "tracker",
    number: 111,
  } as const;
  const CODE = { owner: "acme", repository: "app" } as const;

  it("reads the repository the branch names, as GitHub writes it", () => {
    // In a clone of acme/app, `feature/111-tracker-…` was read
    // as acme/app#111: whose Issue it was could not be read at all.
    const branch = `feature/${issueName(TRACKER)}-naming`;
    expect(branch).toBe("feature/acme/tracker#111-naming");
    expect(issueFromBranch(branch)).toEqual({
      number: 111,
      in: { owner: "acme", repository: "tracker" },
    });
    expect(issueFromBranch("acme/tracker#111")).toEqual({
      number: 111,
      in: { owner: "acme", repository: "tracker" },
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
    const tracker = `feature/${issueName(TRACKER)}-naming`;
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
    expect(branchNamesIssue("feature/Acme/Tracker#111", TRACKER, CODE)).toBe(
      true,
    );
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

describe("a GitHub address whose host is in another case", () => {
  it("is the same address, for a repository as for an item", () => {
    expect(parseGitHubRepositoryUrl("HTTPS://GitHub.com/Acme/App")).toEqual({
      owner: "Acme",
      repository: "App",
    });
    expect(linkedItem("https://GitHub.com/acme/app/issues/9")).toBe(
      linkedItem("https://github.com/acme/app/issues/9"),
    );
  });
});

describe("one id and one name for an item", () => {
  const ID = "https://github.com/acme/app/issues/9";

  it("is the same however its page is written", () => {
    for (const url of [
      "https://github.com/Acme/App/pull/9",
      "http://www.github.com/acme/app/pull/9/files#diff",
      " https://github.com/acme/app/pull/9#issuecomment-1 ",
      "https://github.com/acme/app/pull/9/",
      "https://github.com/Acme/app/issues/9",
      ID,
    ])
      expect([linkedItem(url), linkId(url)]).toEqual([ID, ID]);
    expect(
      itemId({
        owner: "Acme",
        repository: "App",
        number: 9,
      }),
    ).toBe(ID);
  });

  it("is no other link's, which is kept as itself", () => {
    for (const url of ["https://notion.so/page", "https://github.com/acme/app"])
      expect([linkedItem(url), linkId(url), linkName(url)]).toEqual([
        undefined,
        url,
        url,
      ]);
  });

  it("tells one item by either of its pages, on an Enterprise host too", () => {
    expect(linkId("https://ghe.example.com/Acme/App/issues/9")).toBe(
      linkId("http://ghe.example.com/acme/app/pull/9/files"),
    );
    expect(linkId("https://ghe.example.com/acme/app/issues/9")).not.toBe(
      linkId("https://github.com/acme/app/issues/9"),
    );
    expect(linkedItem("https://ghe.example.com/acme/app/pull/9")).toBe(
      undefined,
    );
  });

  it("reads back the name it writes", () => {
    const item = { owner: "Acme", repository: "app.js", number: 9 };
    expect(parseIssueName(issueName(item))).toEqual(item);
    expect(parseIssueName("acme/app/pull#9")).toBeUndefined();
    expect(linkName("https://github.com/Acme/app.js/pull/9/files")).toBe(
      issueName(item),
    );
  });
});

describe("itemsById", () => {
  const pull = {
    owner: "acme",
    repository: "app",
    number: 5,
    kind: "pull",
  } as const;

  it("finds a pull request by a link that names its page as an Issue's, and counts it once", () => {
    const items = itemsById([pull]);
    expect(
      items.get(linkId("https://github.com/Acme/app/issues/5#issuecomment-1")),
    ).toBe(pull);
    expect(items.has(linkId("https://github.com/acme/app/pull/5"))).toBe(true);
    expect(items.size).toBe(1);
    // GitHub numbers the two together: one number is one item.
    expect(itemsById([pull, { ...pull, kind: "issue" }]).size).toBe(1);
  });
});
