import { describe, expect, it } from "vitest";
import { Agent } from "./agent.js";
import { AgentProfile } from "./agentProfile.js";
import { agentProfileId, agentId, workspaceId } from "./ids.js";
import { DomainErrorCode } from "./domainError.js";
import { Workspace } from "./workspace.js";
import { workspaceLocation } from "./location.js";
import { codeOf } from "./domainError.testKit.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
const UUID_B = "550e8400-e29b-41d4-a716-446655440001";
const UUID_C = "550e8400-e29b-41d4-a716-446655440002";

describe("workspace lifecycle", () => {
  const profile = AgentProfile.create(
    agentProfileId("codex"),
    "Codex",
    "codex",
    "codex",
  );

  it("can be closed while its folder is missing", () => {
    // A workspace whose folder is gone is exactly the one a person closes,
    // so `unavailable` has to be a state a close can start from. The Close
    // action on the unavailable surface used to fail on this.
    const workspace = new Workspace(
      workspaceId(UUID_A),
      workspaceLocation({ kind: "local", path: "/dev/project" }),
    );
    workspace.markUnavailable("root_missing");
    expect(workspace.beginClose()).toBe(true);
    expect(workspace.close.kind).toBe("running");
    // The folder is still missing: the two facts are independent, and neither
    // overwrites the other any more.
    expect(workspace.state.kind).toBe("unavailable");
  });

  it("keeps agents when unavailable but refuses new ones", () => {
    const owner = workspaceId(UUID_A);
    const workspace = new Workspace(
      owner,
      workspaceLocation({ kind: "local", path: "/dev/project" }),
    );
    workspace.addAgent(
      Agent.create(agentId(UUID_B), owner, profile, 1, "starting"),
    );
    workspace.markUnavailable("root_missing");
    expect(workspace.agents).toHaveLength(1);
    expect(workspace.canCreateAgent).toBe(false);
    expect(
      codeOf(() =>
        workspace.addAgent(
          Agent.create(agentId(UUID_C), owner, profile, 2, "starting"),
        ),
      ),
    ).toBe(DomainErrorCode.WorkspaceUnavailable);
  });
});
