/**
 * An Agent's mark in the Sidebar: its own status, or, from the same fact
 * the Orchestrator's node reads (`troubleStopped`), its task's stop on a trouble
 * report.
 */

import { describe, expect, it } from "vitest";
import { EMPTY_BOARD, type OrchestratorBoardWire } from "../../../ipc/contract";
import { taskWire } from "../../agents/taskFixture";
import { TROUBLE_STOPPED_WORD } from "../StatusMark";
import { agentTooltipFacts } from "./rowDescription";
import { agentMark } from "./status";

const report = (blocking: boolean) => ({
  id: 1,
  blocking,
  origin: "agent" as const,
  title: "wrong",
  markdown: "",
  at: 1,
});

function board(
  blocking: boolean | undefined,
  list: "inProgress" | "waiting" | "answer" = "inProgress",
): OrchestratorBoardWire {
  return {
    ...EMPTY_BOARD,
    [list]: [
      taskWire({
        id: 7,
        ...(blocking === undefined ? {} : { troubles: [report(blocking)] }),
      }),
    ],
    agentStates: {
      a: { task: { id: 7, title: "t", state: "processing" } },
      b: {},
    },
  };
}

const agent = (id: string) =>
  ({ id, status: "working", unread: undefined }) as const;

describe("an Agent's mark in the Sidebar", () => {
  it("is its task's stop when an open blocking trouble stands on its task, in whatever list the board has it", () => {
    for (const list of ["inProgress", "waiting", "answer"] as const)
      expect(agentMark(agent("a"), board(true, list))).toEqual({
        status: "failed",
        word: TROUBLE_STOPPED_WORD,
      });
  });

  it("is its own status with no report, a report that does not block, or no task", () => {
    const own = { status: "working", word: "処理中" };
    expect(agentMark(agent("a"), board(undefined))).toEqual(own);
    expect(agentMark(agent("a"), board(false))).toEqual(own);
    expect(agentMark(agent("b"), board(true))).toEqual(own);
    expect(agentMark(agent("c"), EMPTY_BOARD)).toEqual(own);
  });

  it("says the stop in the row's tooltip", () => {
    const row = {
      ...agent("a"),
      label: "A",
      controlState: { kind: "running" },
    } as unknown as Parameters<typeof agentTooltipFacts>[0];
    expect(
      agentTooltipFacts(row, undefined, undefined, true).map((one) => one.text),
    ).toContain(TROUBLE_STOPPED_WORD);
    expect(agentTooltipFacts(row).map((one) => one.text)).not.toContain(
      TROUBLE_STOPPED_WORD,
    );
  });
});
