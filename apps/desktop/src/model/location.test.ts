import { describe, expect, it } from "vitest";
import { Agent } from "./agent.js";
import { AgentProfile } from "./agentProfile.js";
import { agentProfileId, agentId, workspaceId } from "./ids.js";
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
  const profile = AgentProfile.create(
    agentProfileId("codex"),
    "Codex",
    "codex",
    "codex",
  );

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
    // The whole reason `locationKey` can replace every path comparison that
    // predates SSH: for a local folder it *is* the path, so a key compared
    // against a main worktree git named still matches.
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
      expect(workspaceAt(open, build, written)).toBe(open[1]);
    expect(workspaceAt(open, machineOfHost("other"), "/srv/api")).toBe(
      undefined,
    );
    // It climbs above the root: it says no folder, so none is taken for it.
    expect(workspaceAt(open, build, "/../srv/api")).toBe(undefined);
    expect(folderKey(build, "/srv/api/")).toBe(
      locationKey(
        workspaceLocation({ kind: "ssh", host: "build", path: "/srv/api" }),
      ),
    );
  });

  it("offers an Agent in a Workspace on another machine", () => {
    // An Agent runs where its Workspace's folder is, and that is a machine
    // DevHub has a runtime for either way. Which machine is no longer one of
    // the terms: a host that cannot be reached reports that as a failure
    // naming the host, not as a row that never offered the feature.
    const owner = workspaceId(UUID_A);
    const workspace = new Workspace(
      owner,
      workspaceLocation({ kind: "ssh", host: "build", path: "/srv/api" }),
    );
    expect(workspace.canCreateAgent).toBe(true);
    workspace.addAgent(
      Agent.create(agentId(UUID_B), owner, profile, 1, "starting"),
    );
    expect(workspace.agents).toHaveLength(1);
  });
});

/**
 * `~` is a rendering, and it needs the home of the machine the path is on.
 */
describe("writing a path the way its owner writes it", () => {
  it("abbreviates the home directory and what is under it", () => {
    expect(abbreviateHome("/Users/example/projects/x", "/Users/example")).toBe(
      "~/projects/x",
    );
    expect(abbreviateHome("/Users/example", "/Users/example")).toBe("~");
    // A trailing slash on the home is the same home.
    expect(abbreviateHome("/Users/example/x", "/Users/example/")).toBe("~/x");
  });

  it("leaves everything else exactly as it was", () => {
    // Not under it, and not under it by being a longer name that starts the
    // same way — `/Users/example2` is somebody else's folder.
    expect(abbreviateHome("/srv/api", "/Users/example")).toBe("/srv/api");
    expect(abbreviateHome("/Users/example2/x", "/Users/example")).toBe(
      "/Users/example2/x",
    );
    // A machine that has not answered yet.
    expect(abbreviateHome("/srv/api", undefined)).toBe("/srv/api");
  });

  it("refuses a home that would swallow every path on the machine", () => {
    // `/` is not a home. It is the one wrong answer that looks like a right
    // one: every absolute path would come back as `~`-something.
    expect(abbreviateHome("/srv/api", "/")).toBe("/srv/api");
    expect(abbreviateHome("/srv/api", "")).toBe("/srv/api");
    expect(abbreviateHome("/srv/api", "relative/home")).toBe("/srv/api");
  });
});
