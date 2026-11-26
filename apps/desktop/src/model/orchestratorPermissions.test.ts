import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  GRANT_HEAD,
  grantAllowedTools,
  grantMessage,
  permissionProblem,
  withGrant,
} from "./orchestratorPermissions.js";
import { withOrchestratorSkill } from "../main/orchestrator/orchestratorSkill.js";
import { eventsMessage } from "../main/orchestrator/events.js";

describe("orchestrator permissions", () => {
  it("grants the charter's own work by default", () => {
    const grant = grantMessage(DEFAULT_ORCHESTRATOR_PERMISSIONS)!;
    for (const op of ["agent stop", "agent new", "escalation answer"])
      expect(grant).toContain(`devhub --tell ${op}`);
    expect(grant.startsWith(GRANT_HEAD)).toBe(true);
    expect(grant).toContain("[orchestrator] permissions");
  });

  it("never grants an irreversible operation", () => {
    for (const op of [
      "branch delete",
      "git push",
      "pr merge",
      "release",
      "deploy",
    ])
      expect(permissionProblem(op)).toBeDefined();
    const grant = grantMessage(["agent stop", "pr merge"])!;
    expect(grant).not.toContain("devhub --tell pr merge");
    expect(grantAllowedTools(["agent stop", "pr merge"])).toEqual([
      "Bash(devhub --tell agent stop:*)",
    ]);
  });

  it("puts the grant after the message once, and nothing when none is granted", () => {
    const once = withGrant("hello", ["task"]);
    expect(once.startsWith("hello")).toBe(true);
    expect(once).toContain(GRANT_HEAD);
    expect(withGrant(once, ["task"])).toBe(once);
    expect(withGrant("hello", [])).toBe("hello");
  });

  it("says the grant in devhub.init, and nothing when none is granted", () => {
    const prompts = {
      event_prompt: "{EVENT}",
      init_prompt: undefined,
      permissions: ["agent stop"],
    };
    expect(
      eventsMessage([{ type: "devhub.init" }], prompts, 0).includes(GRANT_HEAD),
    ).toBe(true);
    expect(
      eventsMessage(
        [{ type: "devhub.init" }],
        { ...prompts, permissions: [] },
        0,
      ),
    ).not.toContain(GRANT_HEAD);
  });

  it("adds the grant as Claude permission rules", () => {
    const skilled = withOrchestratorSkill(
      { kind: "claude", args: [] },
      { root: "/r", skillFile: "/r/s", permissions: ["agent stop", "task"] },
    );
    expect(skilled.args).toContain(
      "--allowedTools=Bash(devhub --tell agent stop:*),Bash(devhub --tell task:*)",
    );
  });
});
