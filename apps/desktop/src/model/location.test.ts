import { anAgentId, aWorkspaceId } from "./ids.testKit.js";
import { codex } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import { Agent } from "./agent.js";
import { DomainErrorCode } from "./domainError.js";
import {
  abbreviateHome,
  folderKey,
  locationKey,
  locationLabel,
  sshHost,
  workspaceAt,
  workspaceLocation,
  workspaceRoot,
} from "./location.js";
import { machineOfHost, THIS_MACHINE } from "./machineId.js";
import { Workspace } from "./workspace.js";
import { codeOf } from "./domainError.testKit.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
const UUID_B = "550e8400-e29b-41d4-a716-446655440001";

describe("paths", () => {
  it("normalises lexically and rejects escapes above the root", () => {
    expect(workspaceRoot("/dev/./worktree/../repo")).toBe(
      workspaceRoot("/dev/repo"),
    );
    expect(workspaceRoot("/dev/./repo")).toBe("/dev/repo");
    expect(codeOf(() => workspaceRoot("relative/repo"))).toBe(
      DomainErrorCode.InvalidPath,
    );
    expect(codeOf(() => workspaceRoot("/../repo"))).toBe(
      DomainErrorCode.InvalidPath,
    );
    expect(codeOf(() => workspaceRoot("/.."))).toBe(
      DomainErrorCode.InvalidPath,
    );
  });
});

describe("where a Workspace's folder is", () => {
  const profile = codex;

  it("names a machine, or says the folder is on this one", () => {
    expect(workspaceLocation({ kind: "local", path: "/dev/api" })).toEqual({
      kind: "local",
      path: "/dev/api",
    });
    expect(
      workspaceLocation({
        kind: "ssh",
        host: "build.example.com",
        path: "/srv/./api",
      }),
    ).toEqual({ kind: "ssh", host: "build.example.com", path: "/srv/api" });
  });

  it("takes an alias, a user@host and a port, and nothing that would re-parse", () => {
    expect(sshHost("build")).toBe("build");
    expect(sshHost("  deploy@build.example.com  ")).toBe(
      "deploy@build.example.com",
    );
    expect(sshHost("build-1.example.com")).toBe("build-1.example.com");
    expect(sshHost("build.example.com:2222")).toBe("build.example.com:2222");
    // Each of these would silently become a different URI as an authority, or
    // an option of `ssh`'s.
    for (const bad of [
      "",
      "a b",
      "build/etc",
      "build\nx",
      "ssh://build",
      "-F~",
      "-Jbuild",
    ]) {
      expect(codeOf(() => sshHost(bad))).toBe(DomainErrorCode.InvalidHost);
    }
  });

  it("makes a local folder's identity its path, exactly as it always was", () => {
    expect(
      locationKey(workspaceLocation({ kind: "local", path: "/dev/api" })),
    ).toBe("/dev/api");
  });

  it("tells two machines' identical paths apart", () => {
    const one = workspaceLocation({
      kind: "ssh",
      host: "a.example.com",
      path: "/srv/api",
    });
    const two = workspaceLocation({
      kind: "ssh",
      host: "b.example.com",
      path: "/srv/api",
    });
    expect(locationKey(one)).not.toBe(locationKey(two));
    expect(locationLabel(one)).toBe("a.example.com:/srv/api");
    expect(locationLabel(two)).toBe("b.example.com:/srv/api");
  });

  it("finds the Workspace on a folder however the folder is written", () => {
    const build = machineOfHost("build");
    const open = [
      { machine: THIS_MACHINE, root: "/srv/api" },
      { machine: build, root: "/srv/api" },
    ];
    for (const written of ["/srv/api", "/srv/api/", "/srv//x/../api"])
      expect(workspaceAt(open, { machine: build, root: written })).toBe(
        open[1],
      );
    expect(
      workspaceAt(open, { machine: machineOfHost("other"), root: "/srv/api" }),
    ).toBe(undefined);
    // It climbs above the root.
    expect(workspaceAt(open, { machine: build, root: "/../srv/api" })).toBe(
      undefined,
    );
    expect(folderKey(build, "/srv/api/")).toBe(
      locationKey(
        workspaceLocation({ kind: "ssh", host: "build", path: "/srv/api" }),
      ),
    );
  });

  it("offers an Agent in a Workspace on another machine", () => {
    const owner = aWorkspaceId(UUID_A);
    const workspace = new Workspace(
      owner,
      workspaceLocation({ kind: "ssh", host: "build", path: "/srv/api" }),
    );
    expect(workspace.canCreateAgent).toBe(true);
    workspace.addAgent(
      Agent.create(anAgentId(UUID_B), owner, profile, 1, "starting"),
    );
    expect(workspace.agents).toHaveLength(1);
  });
});

describe("writing a path the way its owner writes it", () => {
  it("abbreviates the home directory and what is under it", () => {
    expect(abbreviateHome("/Users/example/projects/x", "/Users/example")).toBe(
      "~/projects/x",
    );
    expect(abbreviateHome("/Users/example", "/Users/example")).toBe("~");
    // A slash at the home's end.
    expect(abbreviateHome("/Users/example/x", "/Users/example/")).toBe("~/x");
  });

  it("leaves everything else exactly as it was", () => {
    // `/Users/example2` is somebody else's folder.
    expect(abbreviateHome("/srv/api", "/Users/example")).toBe("/srv/api");
    expect(abbreviateHome("/Users/example2/x", "/Users/example")).toBe(
      "/Users/example2/x",
    );
    // A machine that has not answered yet.
    expect(abbreviateHome("/srv/api", undefined)).toBe("/srv/api");
  });

  it("refuses a home that would swallow every path on the machine", () => {
    expect(abbreviateHome("/srv/api", "/")).toBe("/srv/api");
    expect(abbreviateHome("/srv/api", "")).toBe("/srv/api");
    expect(abbreviateHome("/srv/api", "relative/home")).toBe("/srv/api");
  });
});
