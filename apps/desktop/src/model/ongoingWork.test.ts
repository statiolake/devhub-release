import { describe, expect, it } from "vitest";
import {
  agentsComeBack,
  ongoingLoss,
  ongoingReturns,
  ongoingWork,
} from "./ongoingWork.js";
import type { AgentGoal, GoalStatus } from "./goal.js";

describe("what goes on by itself", () => {
  const goal = (status: GoalStatus, objective = "テストを通す") => ({
    loop: undefined,
    goal: { objective, status } as AgentGoal,
  });

  it("is named by its first words, while it goes on", () => {
    expect(ongoingWork(goal("checking"))).toEqual({ goal: "テストを通す" });
    expect(ongoingWork(goal("paused"))).toEqual({});
    expect(ongoingWork(goal("complete"))).toEqual({});
    expect(ongoingWork(goal("active", "一行目\n二行目"))).toEqual({
      goal: "一行目…",
    });
    expect([
      ...ongoingWork(goal("active", "あ".repeat(80))).goal!,
    ]).toHaveLength(40);
  });

  it("comes back as its Agent's kind has it, or is said to end", () => {
    const both = { loop: "a", goal: "b" };
    expect(ongoingReturns([{ ...both, profile: { kind: "codex" } }])).toBe(
      "開き直すと、繰り返しと目標は一時停止していて、「再開」を押すと続きます。",
    );
    expect(ongoingReturns([{ ...both, profile: { kind: "claude" } }])).toBe(
      "開き直すと、繰り返しは一時停止していて、「再開」を押すと続きます。Claude Code の目標は、開き直して次のメッセージを送ると続きます。",
    );
    expect(ongoingReturns([{ ...both, profile: { kind: "acp" } }])).toBe(
      "会話を開き直せないエージェントの繰り返しと目標は、ここで終わります。",
    );
    expect(ongoingReturns([])).toBe("");
  });

  it("names the messages not delivered, which nothing brings back", () => {
    const undelivered = {
      undelivered: 2,
      profile: { kind: "claude" },
    } as const;
    expect(ongoingLoss(undelivered)).toEqual({
      said: "messages to it not delivered yet: 2",
      shown: "まだ届いていないメッセージ 2 件",
    });
    expect(ongoingReturns([undelivered])).toBe(
      "まだ届いていないメッセージは送られず、開き直しても戻りません。",
    );
  });

  it("names a draft that ends with its Agent, and does not say that one comes back", () => {
    const draft = { draftEnds: true, profile: { kind: "claude" } } as const;
    expect(ongoingLoss(draft)).toEqual({
      said: "a draft to it is not sent",
      shown: "送っていない下書き",
    });
    expect(agentsComeBack([draft])).toBe(
      "送っていない下書きは、相手のセッションがまだないので残りません。要るものは先にコピーしてください。",
    );
  });

  it("is said with the conversations that stay, of those that can be opened again", () => {
    const stays = "会話は残り、「最近閉じた項目」から開き直せます。";
    expect(agentsComeBack([])).toBe("");
    expect(agentsComeBack([{ profile: { kind: "acp" } }])).toBe("");
    expect(agentsComeBack([{ profile: { kind: "claude" } }])).toBe(stays);
    expect(
      agentsComeBack([
        { profile: { kind: "acp" } },
        { profile: { kind: "codex" } },
      ]),
    ).toBe(`開き直せる${stays}`);
  });
});
