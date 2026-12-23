import { describe, expect, it } from "vitest";
import { DomainError, DomainErrorCode } from "./domainError.js";
import { gitHubRepositoryOf, remoteIdentity } from "./remoteIdentity.js";

function codeOf(run: () => unknown): DomainErrorCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : undefined;
  }
  return undefined;
}

describe("remote identity", () => {
  it("normalises https and ssh aliases without credentials", () => {
    const https = remoteIdentity(
      "https://USER:secret@GitHub.com/Owner/Repo.git",
    );
    const ssh = remoteIdentity("git@github.com:owner/repo.git");
    const scp = remoteIdentity("alice@github.com:OWNER/Repo.git");
    expect(https).toBe("github.com/owner/repo");
    expect(ssh).toBe(https);
    expect(scp).toBe(ssh);
  });

  it("drops only the scheme's own default port", () => {
    expect(remoteIdentity("https://github.com:443/OWNER/Repo.git")).toBe(
      "github.com/owner/repo",
    );
    expect(remoteIdentity("https://github.com:8443/OWNER/Repo.git")).toBe(
      "github.com:8443/owner/repo",
    );
    expect(remoteIdentity("http://code.example:80/Owner/Repo")).toBe(
      remoteIdentity("http://code.example/Owner/Repo"),
    );
    expect(remoteIdentity("ssh://git@code.example:22/Owner/Repo")).toBe(
      remoteIdentity("ssh://git@code.example/Owner/Repo"),
    );
    expect(remoteIdentity("ssh://git@code.example:2222/Owner/Repo")).toBe(
      "code.example:2222/Owner/Repo",
    );
  });

  it("keeps non-GitHub paths case sensitive and rejects traversal", () => {
    expect(remoteIdentity("https://code.example/Owner/Repo.git")).toBe(
      "code.example/Owner/Repo",
    );
    expect(
      codeOf(() => remoteIdentity("https://code.example/owner/../repo")),
    ).toBe(DomainErrorCode.InvalidRemote);
  });

  it("names the GitHub repository a remote is, and none for another host", () => {
    expect(
      gitHubRepositoryOf(remoteIdentity("git@github.com:Acme/App.git")),
    ).toEqual({ owner: "acme", repository: "app" });
    expect(
      gitHubRepositoryOf(remoteIdentity("https://code.example/acme/app")),
    ).toBeUndefined();
    expect(gitHubRepositoryOf(remoteIdentity("gh:acme/app"))).toBeUndefined();
  });
});
