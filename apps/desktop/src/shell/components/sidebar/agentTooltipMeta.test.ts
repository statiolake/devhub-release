/**
 * An Agent's own key/value pairs in its row's tooltip: quiet `key: value`
 * lines after what the row leads with, and nothing for an Agent with none.
 */

import { aWorkspaceId } from "../../../model/ids.testKit";
import { agentRow } from "../../../ipc/appShell.testKit";
import { taskId } from "../../../model/orchestrationIds";
import { taskWire } from "../../agents/task.fixture";
import { describe, expect, it } from "vitest";
import type { AgentWire } from "../../../ipc/appShell";
import { agentNote, agentRowFacts, agentTooltipFacts } from "./rowDescription";

function agent(overrides: Partial<AgentWire> = {}): AgentWire {
  return agentRow("a-1", aWorkspaceId("w-1"), {
    ordinal: 1,
    name: "Reviewer",
    named: true,
    ...overrides,
  });
}

describe("an Agent's metadata in its tooltip", () => {
  it("is one quiet line a pair, after the name", () => {
    const facts = agentTooltipFacts(
      agent({ meta: { role: "reviewer", parent: "b-2" } }),
    );
    expect(facts.map((fact) => [fact.text, fact.style])).toEqual([
      ["Reviewer", undefined],
      ["role: reviewer", "muted"],
      ["parent: b-2", "muted"],
    ]);
  });

  it("adds nothing for an Agent with none", () => {
    expect(agentTooltipFacts(agent()).map((fact) => fact.text)).toEqual([
      "Reviewer",
    ]);
  });

  it("says why it may not be doing what its mark says, and who pays: the rail says it nowhere else", () => {
    const row = agent({
      launch: { kind: "under_way", step: "starting" },
      billing: "api",
      billingVia: "profile",
      account: "Claude (B)",
    } as Partial<AgentWire>);
    const lines = agentTooltipFacts(row).map((fact) => fact.text);
    expect(lines).toContain(agentNote(row));
    expect(lines).toContain(
      "API 課金: プロファイルが CLI に API キーを渡している",
    );
    // The row's name says the same to who sees no mark.
    const spoken = agentRowFacts(row).map((fact) => fact.text);
    expect(spoken).toEqual(expect.arrayContaining(lines.slice(1)));
  });

  it("says an Agent under the orchestrator's management is", () => {
    expect(
      agentTooltipFacts(agent({ managed: true })).map((fact) => [
        fact.icon,
        fact.text,
      ]),
    ).toContainEqual(["orchestrator", "Orchestrator が管理"]);
  });

  it("says what the orchestration says of it: its task, and needs action", () => {
    const lines = agentTooltipFacts(
      agent({ managed: true }),
      { needsAction: "agent_untasked" },
      taskWire({ id: taskId(12), title: "ログイン修正", state: "waiting" }),
    ).map((fact) => [fact.icon, fact.text]);
    expect(lines).toEqual(
      expect.arrayContaining([
        ["orchestratorWaiting", "%12 (待機): ログイン修正"],
        ["orchestratorNeedsAction", "要対応: どのタスクにも紐づいていない"],
      ]),
    );
    expect(
      agentTooltipFacts(
        agent({ managed: true }),
        undefined,
        taskWire({ id: taskId(3), title: "A", state: "processing" }),
      ).map((fact) => [fact.icon, fact.text]),
    ).toContainEqual(["orchestrator", "%3 (進行中): A"]);
    // Nobody moves it: the △, as its row's mark.
    expect(
      agentTooltipFacts(
        agent({ managed: true }),
        undefined,
        taskWire({ id: taskId(4), title: "B", state: "neglected" }),
      ).map((fact) => [fact.icon, fact.text]),
    ).toContainEqual(["orchestratorNeedsAction", "%4 (放置): B"]);
  });

  it("says a task 処理中 held for a run slot is queued, beside its state", () => {
    expect(
      agentTooltipFacts(
        agent({ managed: true }),
        undefined,
        taskWire({
          id: taskId(3),
          title: "A",
          state: "processing",
          queued: true,
        }),
      ).map((fact) => [fact.icon, fact.text]),
    ).toContainEqual(["orchestrator", "%3 (進行中 · キュー待ち): A"]);
  });
});
