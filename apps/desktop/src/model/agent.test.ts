import { describe, expect, it } from "vitest";
import { Agent, agentRestart, interruptsNothing } from "./agent.js";
import { AGENT_NAME_MAX } from "./agentName.js";
import type { AgentAsk } from "./agentLaunch.js";
import {
  AGENT_PROFILE_KINDS,
  AgentProfile,
  type AgentProfileKind,
  presentationOf,
} from "./agentProfile.js";
import { agentProfileId, agentId, workspaceId, sessionId } from "./ids.js";
import type { AgentFailureCode } from "./agentFailure.js";
import { DomainErrorCode } from "./domainError.js";
import { codeOf } from "./domainError.testKit.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
const UUID_B = "550e8400-e29b-41d4-a716-446655440001";

describe("agent naming", () => {
  const profile = AgentProfile.create(
    agentProfileId("codex"),
    "Codex",
    "codex",
    "codex",
    ["--full-auto"],
  );

  it("derives a name from the profile and ordinal, and takes an override", () => {
    const agent = Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      profile,
      2,
      "starting",
    );
    expect(agent.name).toBe("Codex 2");
    agent.rename("Investigator");
    expect(agent.name).toBe("Investigator");
    agent.resetName();
    expect(agent.name).toBe("Codex 2");
  });

  /**
   * Named is who chose the words. Only `rename` is a person's word, so only it
   * names an Agent; `resetName` hands the name back to DevHub.
   */
  it("is named by a rename and only by one, and unnamed by a reset", () => {
    const agent = Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      profile,
      2,
      "starting",
    );
    expect(agent.named).toBe(false);
    expect(agent.rename("Investigator")).toBe(true);
    expect(agent.named).toBe(true);
    expect(agent.resetName()).toBe(true);
    expect(agent.named).toBe(false);
  });

  it("is named when somebody types the label it has", () => {
    const agent = Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      profile,
      2,
      "starting",
    );
    expect(agent.name).toBe("Codex 2");
    expect(agent.rename("Codex 2")).toBe(true);
    expect(agent.named).toBe(true);
    expect(agent.rename("Codex 2")).toBe(false);
  });

  it("refuses a name longer than an Agent's may be, given or restored, and counts characters", () => {
    const agent = Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      profile,
      1,
      "starting",
    );
    expect(agent.rename("\u{1f600}".repeat(AGENT_NAME_MAX))).toBe(true);
    const long = "a".repeat(AGENT_NAME_MAX + 1);
    expect(codeOf(() => agent.rename(long))).toBe(
      DomainErrorCode.InvalidDisplayName,
    );
    expect(
      codeOf(() => AgentProfile.create(profile.id, long, "codex", "codex", [])),
    ).toBe(DomainErrorCode.InvalidDisplayName);
  });

  it("refuses a blank rename", () => {
    const agent = Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      profile,
      1,
      "starting",
    );
    expect(codeOf(() => agent.rename("   "))).toBe(
      DomainErrorCode.InvalidDisplayName,
    );
  });
});

describe("how an Agent is shown", () => {
  const profile = (kind: AgentProfileKind) =>
    AgentProfile.create(agentProfileId(kind), kind, kind, kind);

  it("is DevHub's conversation view for every CLI it speaks to, and a terminal for the person's own command", () => {
    for (const kind of AGENT_PROFILE_KINDS) {
      const shown = kind === "custom" ? "tui" : "gui";
      expect(presentationOf(kind)).toBe(shown);
      const agent = Agent.create(
        agentId(UUID_A),
        workspaceId(UUID_B),
        profile(kind),
        1,
        "starting",
      );
      expect(agent.profile.presentation).toBe(shown);
      expect(agent.presentation).toBe(shown);
    }
  });
});

describe("an Agent that has not started", () => {
  const launching = (ask?: AgentAsk) =>
    Agent.create(
      agentId(UUID_A),
      workspaceId(UUID_B),
      AgentProfile.create(agentProfileId("codex"), "Codex", "codex", "codex"),
      1,
      "connecting",
      ask,
    );

  it("says its step, then why it failed, then nothing once it runs", () => {
    const agent = launching();
    expect(agent.launch).toEqual({
      kind: "under_way",
      step: "connecting",
      blank: true,
    });
    expect(agent.launchAt("starting")).toBe(true);
    expect(agent.launchAt("starting")).toBe(false);
    agent.launchFailed({
      code: "tmux_command_failed",
      reason: { message: "no tmux", shown: "tmux がありません。" },
    });
    expect(agent.launch).toEqual({ kind: "failed" });
    expect(agent.failure).toEqual({
      code: "tmux_command_failed",
      reason: { message: "no tmux", shown: "tmux がありません。" },
    });
    // Tried again: what it failed with is over.
    expect(agent.launchAt("starting")).toBe(true);
    expect(agent.failure).toBeUndefined();
    agent.launched(agent.profile);
    expect(agent.launch).toBeUndefined();
  });

  it("is known to have an empty conversation only when a person asked for a new one", () => {
    const blank = (ask?: AgentAsk) => {
      const { launch } = launching(ask);
      return launch?.kind === "under_way" && launch.blank === true;
    };
    expect(blank()).toBe(true);
    expect(
      blank({ extraArgs: [], stays: true, resume: sessionId("s-1") }),
    ).toBe(false);
    // A program's, which has its first message with it.
    expect(blank({ extraArgs: [], stays: false })).toBe(false);
  });

  it("is closed without a question, and is not restarted or carried on", () => {
    const agent = {
      name: "Codex",
      presentation: "gui" as const,
      profile: { kind: "codex" as const },
      status: "unknown" as const,
      failure: undefined,
      close: { kind: "idle" as const },
    };
    for (const launch of [
      { kind: "under_way", step: "starting" },
      { kind: "failed" },
    ] as const) {
      expect(interruptsNothing({ ...agent, launch })).toBe(true);
      expect(agentRestart({ ...agent, launch }).kind).toBe("refused");
    }
  });
});

describe("what Restart Session is for an Agent", () => {
  const gui = (code?: AgentFailureCode) => ({
    name: "Claude 1",
    profile: { kind: "claude" as const },
    close: { kind: "idle" as const },
    ...(code === undefined ? {} : { failure: { code } }),
  });

  it("is available for a GUI Agent, and most of all for one its CLI stopped", () => {
    expect(agentRestart(gui())).toEqual({ kind: "available" });
    expect(agentRestart(gui("conversation_not_signed_in"))).toEqual({
      kind: "available",
    });
    expect(agentRestart(gui("conversation_refused"))).toEqual({
      kind: "available",
    });
  });

  it("is refused, saying why, where DevHub could not follow a CLI started again", () => {
    for (const [code, why] of [
      ["conversation_host_lost", /のホストに接続できず/],
      ["conversation_protocol_mismatch", /再起動しても同じところで止まります/],
      ["conversation_failed", /表示される場所で追跡を再試行する/],
    ] as const) {
      const restart = agentRestart(gui(code));
      expect(restart.kind).toBe("refused");
      if (restart.kind === "refused") expect(restart.reason).toMatch(why);
    }
  });

  it("says what to do instead by whether the CLI's own resume command is known", () => {
    for (const [kind, instead] of [
      ["codex", /このエージェントの CLI をターミナルで開く/],
      ["cursor", /新しいエージェントを始めてください/],
    ] as const)
      expect(
        agentRestart({
          name: "Agent 1",
          profile: { kind },
          close: { kind: "idle" },
          failure: { code: "conversation_protocol_mismatch" },
        }),
      ).toMatchObject({ reason: expect.stringMatching(instead) as string });
  });

  it("is refused for one that is closing, or whose close failed", () => {
    for (const close of [
      { kind: "running" },
      { kind: "failed", step: "agents", diagnostic: "cleanup_failed" },
    ] as const)
      expect(agentRestart({ ...gui(), close })).toMatchObject({
        reason: expect.stringMatching(
          /再起動できるのは動いているエージェントのセッションだけです/u,
        ) as string,
      });
  });

  it("is available for an Agent that runs the person's own command", () => {
    expect(
      agentRestart({
        name: "Shell 1",
        profile: { kind: "custom" },
        close: { kind: "idle" },
      }),
    ).toEqual({ kind: "available" });
  });
});
