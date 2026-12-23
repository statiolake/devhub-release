import { taskId } from "../../model/orchestrationIds";
import { describe, expect, it } from "vitest";
import { EMPTY_BOARD, type TaskWire } from "../../ipc/orchestratorBoard";
import { summaryGroups } from "./OrchestratorSummary";
import { taskWire } from "./task.fixture";

describe("the summary's counts", () => {
  const board = (tasks: readonly TaskWire[]) => ({ ...EMPTY_BOARD, tasks });

  it("are what calls the person and what runs: the person's, the members', the leaders'", () => {
    expect(summaryGroups(board([])).map((one) => one.name)).toEqual([
      "マスター",
      "メンバー",
      "リーダー",
    ]);
  });

  it("count a task that waits or whose cards are not read nowhere: the diagram says those", () => {
    const groups = summaryGroups(
      board([
        taskWire({ id: taskId(1), state: "unread" }),
        taskWire({ id: taskId(2), state: "waiting" }),
      ]),
    );
    const counts = groups.flatMap((one) => one.counts);
    expect(counts.map((one) => one.label)).not.toContain("読込中");
    expect(counts.map((one) => one.label)).not.toContain("待機");
    expect(counts.map((one) => one.count)).toEqual(counts.map(() => 0));
  });
});
