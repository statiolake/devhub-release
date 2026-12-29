import { describe, expect, it } from "vitest";
import { memberCondition, taskCondition, type Condition } from "./condition.js";
import { entryId, requestId } from "./conversation.js";
import type { AgentId } from "./ids.js";
import { anAgentId } from "./ids.testKit.js";
import { gateId, taskId, troubleId } from "./orchestrationIds.js";
import { withAgentsNow } from "./resumedAgents.js";
import { bindAgent, succeedAgent } from "./taskAgents.js";
import { made } from "./tasks.testKit.js";
import type { Trouble } from "./troubles.js";
import { EMPTY_TASKS, type TasksFile } from "./tasksFile.js";

const WAS = anAgentId("was");
const NOW = anAgentId("now");
const T = taskId(1);

const bound = bindAgent(made(), { agentId: WAS, name: "Sora" }, 1);
const resumed = succeedAgent(bound, WAS, { agentId: NOW, name: "Sora" }, 2);

const trouble = (id: number): Trouble => ({
  id: troubleId(id),
  taskId: T,
  origin: "member",
  blocking: true,
  title: "",
  markdown: "",
  at: 1,
});

/** What names an agent, as `id`: of the agent, and of one run of its program. */
const naming = (id: AgentId, ofRun: AgentId): TasksFile => {
  const row = (condition: Condition<"usage_limit">) => ({
    ...condition,
    text: "",
    at: 1,
  });
  return {
    ...EMPTY_TASKS,
    tasks: [resumed],
    gates: [
      {
        id: gateId(1),
        conditions: [{ kind: "time", at: 5 }],
        by: { kind: "agent", agentId: id },
        createdAt: 0,
      },
    ],
    rows: [
      {
        ...row(
          taskCondition("usage_limit", T, {
            agentId: id,
            cli: "codex",
            entry: entryId("e1"),
          }),
        ),
        rungs: [{ to: "member", agentId: id, at: 1, text: "" }],
      },
    ],
    troubles: [
      {
        ...trouble(1),
        raisedBy: id,
        condition: memberCondition("member_stopped", T, ofRun),
      },
      {
        ...trouble(2),
        condition: taskCondition("permission", T, {
          agentId: ofRun,
          request: requestId("r1"),
        }),
      },
    ],
  };
};

describe("what the tasks file keeps of an agent resumed under another id (withAgentsNow)", () => {
  it("names the agent by its id of now, and leaves what one run of it asked", () => {
    expect(withAgentsNow(naming(WAS, WAS))).toEqual(naming(NOW, WAS));
  });

  it("is the same file where nothing names an earlier id", () => {
    const file = naming(NOW, WAS);
    expect(withAgentsNow(file)).toBe(file);
    const fresh = { ...file, tasks: [bound] };
    expect(withAgentsNow(fresh)).toBe(fresh);
  });
});
