import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  GRANT_HEAD,
  grantMessage,
  permissionProblem,
  withPermissionGrant,
} from "./orchestratorPermissions.js";
import { withOrchestratorSkill } from "../main/orchestrator/orchestratorSkill.js";
import { eventsMessage } from "../main/orchestrator/eventWords.js";
import { VERB_CARDS, type VerbCard } from "./verbCards.js";
import { makeTempDir } from "./temp.testKit.js";

describe("orchestrator permissions", () => {
  it("grants the charter's own work by default", () => {
    const grant = grantMessage(DEFAULT_ORCHESTRATOR_PERMISSIONS)!;
    for (const op of ["agent stop", "agent new", "escalation screen"])
      expect(grant).toContain(op);
    // One line: the list is not said once per command.
    expect(grant.split("\n")).toHaveLength(1);
    expect(grant.startsWith(GRANT_HEAD)).toBe(true);
    expect(grant).toContain("[orchestrator] permissions");
  });

  it("lets the leader run these unasked by default", () => {
    expect([...DEFAULT_ORCHESTRATOR_PERMISSIONS].sort()).toEqual(
      `
        agent answer
        agent ask
        agent child
        agent forward
        agent interrupt
        agent new
        agent read
        agent requests
        agent resume
        agent send
        agent stop
        agent wait
        board
        escalation edit
        escalation list
        escalation new
        escalation reraise
        escalation screen
        escalation show
        escalation withdraw
        issue actions
        issue assign
        link agent
        memory edit
        memory forget
        memory show
        orchestrator events
        orchestrator forks
        orchestrator restart
        orchestrator status
        orchestrator stop
        orchestrator timer list
        status
        task
        trouble edit
        trouble list
        trouble new
        trouble screen
        trouble separate
        trouble show
        workspace open
      `
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    );
  });

  it("lets it run nothing unasked that it may not run", () => {
    expect(
      (Object.entries(VERB_CARDS) as [string, VerbCard][])
        .filter(
          ([, { unasked, by }]) =>
            unasked !== undefined && !by.includes("leader"),
        )
        .map(([verb]) => verb),
    ).toEqual([]);
    for (const entry of DEFAULT_ORCHESTRATOR_PERMISSIONS)
      expect(permissionProblem(entry), entry).toBeUndefined();
  });

  it("leaves agent goal out of the default, grantable when the person lists it", () => {
    expect(DEFAULT_ORCHESTRATOR_PERMISSIONS).not.toContain("agent goal");
    expect(permissionProblem("agent goal")).toBeUndefined();
    expect(grantMessage(["agent goal"])).toContain("agent goal");
  });

  it("has agent ask in the default: the leader reads and writes to its members already", () => {
    expect(DEFAULT_ORCHESTRATOR_PERMISSIONS).toContain("agent ask");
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
    expect(grant).not.toContain("pr merge");
  });

  it("puts the grant after the message once, and nothing when none is granted", () => {
    const once = withPermissionGrant("hello", ["task"]);
    expect(once.startsWith("hello")).toBe(true);
    expect(once).toContain(GRANT_HEAD);
    expect(withPermissionGrant(once, ["task"])).toBe(once);
    expect(withPermissionGrant("hello", [])).toBe("hello");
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

  it("adds no Claude permission rules: auto mode's classifier still judges each call", () => {
    const skilled = withOrchestratorSkill(
      { kind: "claude", args: [] as readonly string[] },
      {
        root: "/r",
        skillFile: "/r/s",
        cli: "/r/devhub",
        charterDirectory: makeTempDir("dh-perm-charter-"),
      },
    );
    expect(skilled.args.some((arg) => arg.startsWith("--allowedTools"))).toBe(
      false,
    );
  });
});
