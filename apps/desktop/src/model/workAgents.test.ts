import { sessionId, type SessionId, type AgentId } from "./ids.js";
import type { Agent } from "./agent.js";
import { anAgentId } from "./ids.testKit.js";
import { agentAs } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import {
  adoption,
  isWorkAgent,
  openWorkRecords,
  terminalRelease,
  workTie,
} from "./workAgents.js";

const agent = (
  id: AgentId,
  presentation: "gui" | "tui",
  managed: boolean,
  session?: SessionId,
): Agent =>
  agentAs({
    id,
    presentation,
    managed,
    ...(session === undefined ? {} : { session }),
  });

const RECORDS = [
  { agentId: anAgentId("bound"), sessions: ["s0", "s1"] },
  { agentId: anAgentId("gone"), sessions: ["s2"] },
];

describe("which open agents are a task's work", () => {
  it("reads only open tasks' records", () => {
    expect(
      openWorkRecords([
        { agents: [RECORDS[0]!] },
        { done: { at: 1 }, agents: [RECORDS[1]!] },
      ]),
    ).toEqual([RECORDS[0]]);
  });

  it("is bound by a record's id, or continues the session a record resumes while the agent it names is not open", () => {
    const open = new Set(["bound"]);
    const table: [Agent, ReturnType<typeof workTie>][] = [
      [agent(anAgentId("bound"), "gui", false), "bound"],
      [agent(anAgentId("other"), "gui", false, sessionId("s2")), "continues"],
      [agent(anAgentId("other"), "tui", false, sessionId("s2")), "continues"],
      // The agent the record names is open: it is that record's still.
      [agent(anAgentId("other"), "gui", false, sessionId("s1")), undefined],
      // A past session of a record, not the one it resumes.
      [agent(anAgentId("other"), "gui", false, sessionId("s0")), undefined],
      [agent(anAgentId("other"), "gui", false, sessionId("s9")), undefined],
      [agent(anAgentId("other"), "gui", false), undefined],
    ];
    for (const [one, tie] of table) {
      expect(
        workTie(one, RECORDS, open),
        `${one.id} ${one.session ?? "-"}`,
      ).toBe(tie);
      expect(isWorkAgent(one, RECORDS, open)).toBe(tie !== undefined);
    }
  });

  it("adopts every save a GUI agent an open task's record takes — named or going on with its session — never a terminal nor the orchestrator", () => {
    const agents = [
      agent(anAgentId("bound"), "gui", false),
      agent(anAgentId("cont"), "gui", false, sessionId("s2")),
      agent(anAgentId("term"), "tui", false, sessionId("s2")),
      agent(anAgentId("orch"), "gui", false, sessionId("s0")),
      agent(anAgentId("free"), "gui", false, sessionId("s9")),
      agent(anAgentId("done"), "gui", true, sessionId("s2")),
    ];
    const ids = (list: readonly Agent[]) => list.map((one) => one.id);
    expect(ids(adoption(agents, RECORDS, "orch"))).toEqual(["bound", "cont"]);
  });

  it("takes out of management a managed terminal no task holds, and leaves one a task holds", () => {
    const { release, held } = terminalRelease(
      [
        agent(anAgentId("free"), "tui", true, sessionId("s9")),
        agent(anAgentId("bound"), "tui", true),
        agent(anAgentId("cont"), "tui", true, sessionId("s2")),
        agent(anAgentId("unmanaged"), "tui", false),
        agent(anAgentId("gui"), "gui", true),
      ],
      RECORDS,
    );
    expect(release.map((one) => one.id)).toEqual(["free"]);
    expect(held.map((one) => one.id)).toEqual(["bound", "cont"]);
  });
});
