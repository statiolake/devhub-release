/**
 * An Agent's mark in the Sidebar: its own status, or, from the same fact
 * the Orchestrator's node reads (`troubleStopped`), its task's stop on a trouble
 * report.
 */

import { anAgentId, aWorkspaceId } from "../../../model/ids.testKit";
import { taskId, troubleId } from "../../../model/orchestrationIds";
import { describe, expect, it } from "vitest";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../../ipc/orchestratorBoard";
import { taskWire } from "../../agents/task.fixture";
import type { TaskStateKind } from "../../../model/taskState";
import type { AgentLaunch } from "../../../model/agentLaunch";
import type { AgentId } from "../../../model/ids";
import { TROUBLE_STOPPED_WORD } from "../StatusMark";
import { agentTooltipFacts } from "./rowDescription";
import { agentMark } from "./status";
import { agentRow } from "../../../ipc/appShell.testKit";

const report = (blocking: boolean) => ({
  id: troubleId(1),
  blocking,
  origin: "member" as const,
  title: "wrong",
  markdown: "",
  at: 1,
});

function board(
  blocking: boolean | undefined,
  state: TaskStateKind = "processing",
): OrchestratorBoardWire {
  return {
    ...EMPTY_BOARD,
    tasks: [
      taskWire({
        id: taskId(7),
        state,
        ...(blocking === undefined ? {} : { troubles: [report(blocking)] }),
      }),
    ],
    agentStates: {
      [anAgentId("a")]: { taskId: taskId(7) },
      [anAgentId("b")]: {},
    },
  };
}

const agent = (id: AgentId) =>
  agentRow(id, aWorkspaceId("w"), {
    drawn: { status: "working", unread: undefined },
  });

describe("an Agent's mark in the Sidebar", () => {
  it("is its task's stop when an open blocking trouble stands on its task, whatever the state", () => {
    for (const state of ["processing", "waiting", "answer"] as const)
      expect(agentMark(agent(anAgentId("a")), board(true, state))).toEqual({
        status: "failed",
        word: TROUBLE_STOPPED_WORD,
      });
  });

  it("is its own status with no report, a report that does not block, or no task", () => {
    const own = { status: "working", word: "処理中" };
    expect(agentMark(agent(anAgentId("a")), board(undefined))).toEqual(own);
    expect(agentMark(agent(anAgentId("a")), board(false))).toEqual(own);
    expect(agentMark(agent(anAgentId("b")), board(true))).toEqual(own);
    expect(agentMark(agent(anAgentId("c")), EMPTY_BOARD)).toEqual(own);
  });

  it("is its own status once the person knows of the trouble (「知らせを止める」)", () => {
    const seen = { ...report(true), tasks: [taskId(7)], seen: { at: 2 } };
    expect(
      agentMark(agent(anAgentId("a")), {
        ...board(undefined),
        tasks: [taskWire({ id: taskId(7), troubles: [seen] })],
      }),
    ).toEqual({ status: "working", word: "処理中" });
  });

  it("is its launch while it has not started, whatever its status says", () => {
    const starting = (launch: AgentLaunch) => ({
      ...agent(anAgentId("b")),
      drawn: { status: "unknown" as const, unread: undefined },
      launch,
    });
    expect(
      agentMark(
        starting({ kind: "under_way", step: "connecting" }),
        EMPTY_BOARD,
      ),
    ).toEqual({ status: "working", word: "接続中" });
    expect(agentMark(starting({ kind: "failed" }), EMPTY_BOARD)).toEqual({
      status: "failed",
      word: "起動に失敗",
    });
  });

  it("is no failure where the person did not let it start, or nothing was tried", () => {
    const kept = {
      ...agent(anAgentId("b")),
      launch: { kind: "failed" as const },
    };
    for (const code of ["declined", "not_started"] as const)
      expect(agentMark({ ...kept, failure: { code } }, EMPTY_BOARD)).toEqual({
        status: "held",
        word: "起動していない",
      });
    expect(
      agentMark(
        { ...kept, failure: { code: "tmux_command_failed" } },
        EMPTY_BOARD,
      ),
    ).toEqual({ status: "failed", word: "起動に失敗" });
  });

  it("says the stop in the row's tooltip", () => {
    const row = agent(anAgentId("a"));
    expect(
      agentTooltipFacts(row, undefined, board(true).tasks[0]).map(
        (one) => one.text,
      ),
    ).toContain(TROUBLE_STOPPED_WORD);
    expect(agentTooltipFacts(row).map((one) => one.text)).not.toContain(
      TROUBLE_STOPPED_WORD,
    );
  });
});
