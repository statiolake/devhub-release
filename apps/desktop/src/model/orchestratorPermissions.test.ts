import { describe, expect, it } from "vitest";
import {
  DEFAULT_ORCHESTRATOR_PERMISSIONS,
  GRANT_HEAD,
  grantMessage,
  permissionProblem,
  withGrant,
} from "./orchestratorPermissions.js";
import { withOrchestratorSkill } from "../main/orchestrator/orchestratorSkill.js";
import { eventsMessage } from "../main/orchestrator/events.js";
import { parseTellArguments, TELL_USAGE } from "../main/cli/tell/command.js";
import { makeTempDir } from "./testTemp.js";

/**
 * The leader's commands, as `devhub --tell`'s usage lists them: the command
 * words (no `<arguments>`, no flags) at the head of each line of its
 * orchestrator section.
 */
function leaderCommands(): readonly string[] {
  const lines = TELL_USAGE.split("\n");
  const start = lines.findIndex((line) => line.startsWith("orchestrator ("));
  expect(start).toBeGreaterThan(0);
  const end = lines.findIndex((line, at) => at > start && /^\S/u.test(line));
  return usageCommands(lines.slice(start + 1, end));
}

/** The command words at the head of each indented usage line. */
function usageCommands(lines: readonly string[]): readonly string[] {
  const commands = new Set<string>();
  for (const line of lines) {
    const head = /^ {2}([a-z][a-z-]*(?: [a-z][a-z-]*)*)/u.exec(line);
    if (head !== null) commands.add(head[1]!);
  }
  return [...commands];
}

function granted(command: string): boolean {
  return DEFAULT_ORCHESTRATOR_PERMISSIONS.some(
    (entry) => command === entry || command.startsWith(`${entry} `),
  );
}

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

  it("grants every leader command of the CLI by default", () => {
    const commands = leaderCommands();
    // The section is read: the screening verbs are in it.
    expect(commands).toContain("escalation screen");
    expect(commands).toContain("escalation reraise");
    expect(commands.filter((command) => !granted(command))).toEqual([]);
  });

  it("grants no command the CLI retired or never had", () => {
    const all = usageCommands(TELL_USAGE.split("\n"));
    for (const entry of DEFAULT_ORCHESTRATOR_PERMISSIONS) {
      const parsed = parseTellArguments(entry.split(" "));
      const message = parsed.kind === "invalid" ? parsed.message : "";
      expect(message, entry).not.toMatch(/はなくなりました/u);
      expect(
        all.some(
          (command) => command === entry || command.startsWith(`${entry} `),
        ),
        entry,
      ).toBe(true);
    }
    // A noun granted verb by verb is granted whole: every verb the usage
    // has for it (trouble list and trouble show came with #255).
    for (const noun of ["trouble", "escalation"])
      expect(
        all.filter(
          (command) => command.startsWith(`${noun} `) && !granted(command),
        ),
        noun,
      ).toEqual([]);
    // What the check catches.
    const answer = parseTellArguments(["escalation", "answer"]);
    expect(answer.kind === "invalid" && answer.message).toMatch(
      /はなくなりました/u,
    );
  });

  it("leaves agent goal out of the default, grantable when the person lists it", () => {
    expect(DEFAULT_ORCHESTRATOR_PERMISSIONS).not.toContain("agent goal");
    expect(permissionProblem("agent goal")).toBeUndefined();
    expect(grantMessage(["agent goal"])).toContain("agent goal");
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
